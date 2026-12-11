const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { AbonoEmailOutbox, drainAbonoEmails } = require('../scripts/arca/abono-email-outbox')
const { AbonoAuthorizationService } = require('../scripts/arca/abono-authorization-service')
const { createAbonoRunner } = require('../scripts/arca/run-abono-worker')

function outboxFor(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'patnav-abono-email-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return new AbonoEmailOutbox(directory)
}

function fixture() {
  return {
    selectedCandidate: { cod_cliente: 2653, nro_lugar_entrega: 1, cliente_estado: 0, lugar_fecha_fin_contrato: null, tipo_cliente: 1 },
    abono: {
      codCliente: 2653, nroLugarEntrega: 1, tipoComprobante: 'FA',
      idempotencyKey: 'ABONO-TEST-2653-1', fechaEmision: '2026-11-29',
      fiscalClassification: { destination: 'arca', prefijo: 7 },
      items: [{ importeBruto: 38000 }]
    },
    authorizationPreview: { payload: { environment: 'produccion', representada: '20220334857', cbteTipo: 1, ptoVta: 7, email: 'recipient@example.com' } },
    totals: { legacyGrossTotal: 38000, totalDelta: 0 },
    dispensers: [{ mcontrol2: 'S' }], blocked: false, billingAction: 'crear'
  }
}

const approval = { resultado: 'A', cbteNro: 40542, cae: '86485136963646', caeFchVto: '20261209', ptoVta: 7, cbteTipo: 1 }

function serviceFor({ post, save }) {
  const service = new AbonoAuthorizationService({ repository: { insertAuthorizedAbono: save }, arcaPostFactura: post })
  service.buildBatchPreview = () => ({ previews: [fixture()] })
  service.buildPendingFiscalPreflight = () => ({ processBefore: async () => ({ processedCount: 0 }) })
  return service
}

test('billing omits email, journals authorization, commits, and queues without sending', async t => {
  const outbox = outboxFor(t)
  const calls = []
  const service = serviceFor({
    post: async ({ payload }) => {
      assert.equal(Object.hasOwn(payload, 'email'), false)
      assert.equal(outbox.pending().length, 0)
      calls.push('authorize')
      return { response: approval }
    },
    save: () => {
      assert.equal(outbox.pending()[0].state, 'awaiting_save')
      calls.push('save')
      return { numero: 40542 }
    }
  })
  const result = await service.processBatch({ emailOutbox: outbox })
  assert.deepEqual(calls, ['authorize', 'save'])
  assert.equal(result.results[0].ok, true)
  assert.equal(result.results[0].email_queued, true)
  assert.equal(new AbonoEmailOutbox(outbox.directory).pending()[0].state, 'queued')
})

test('ARCA rejection leaves no sendable email and never saves the invoice', async t => {
  const outbox = outboxFor(t)
  const service = serviceFor({ post: async () => ({ response: { resultado: 'R' } }), save: () => assert.fail('must not save') })
  const result = await service.processBatch({ emailOutbox: outbox })
  assert.equal(result.results[0].ok, false)
  assert.equal(outbox.pending().length, 0)
})

test('authorized invoice with failed SQL remains recoverable and is never emailed', async t => {
  const outbox = outboxFor(t)
  const service = serviceFor({ post: async () => ({ response: approval }), save: () => { throw new Error('SQL unavailable') } })
  const result = await service.processBatch({ emailOutbox: outbox })
  assert.equal(result.results[0].arca_authorized.numero, 40542)
  assert.equal(outbox.pending()[0].approval.cae, approval.cae)
  const sent = await drainAbonoEmails({ outbox, sql: { queryJson: () => [] }, send: () => assert.fail('must not send') })
  assert.equal(sent[0].state, 'awaiting_save')
})

test('email journal failure after authorization cannot prevent SQL commit', async t => {
  const outbox = outboxFor(t)
  const authorized = outbox.authorized.bind(outbox)
  outbox.authorized = (...args) => { authorized(...args); throw new Error('disk unavailable') }
  let saved = false
  const service = serviceFor({ post: async () => ({ response: approval }), save: () => { saved = true; return {} } })
  const result = await service.processBatch({ emailOutbox: outbox })
  assert.equal(saved, true)
  assert.equal(result.results[0].ok, true)
  assert.match(result.results[0].email_warning, /disk unavailable/)
})

test('background mail sends only after matching the saved CAE and total', async t => {
  const outbox = outboxFor(t)
  outbox.committed(outbox.authorized(outbox.prepare(fixture()), approval))
  let sends = 0
  const sql = { queryJson: () => [{ cae: approval.cae, total: 38000 }] }
  const send = async request => {
    sends++
    assert.equal(request.payload.cbteNro, 40542)
    assert.equal(request.payload.email, 'recipient@example.com')
    assert.equal(request.operation, 'automatico')
    return { ok: true, response: { email: { status: 'sent' } } }
  }
  await drainAbonoEmails({ outbox, sql, send })
  await drainAbonoEmails({ outbox, sql, send })
  assert.equal(sends, 1)
})

test('interrupted send checks server delivery before retrying and avoids duplicate email', async t => {
  const outbox = outboxFor(t)
  outbox.committed(outbox.authorized(outbox.prepare(fixture()), approval))
  const sql = { queryJson: () => [{ cae: approval.cae, total: 38000 }] }
  await drainAbonoEmails({ outbox, sql, send: async () => { throw new Error('timeout') } })
  assert.equal(outbox.pending()[0].state, 'sending')
  await drainAbonoEmails({
    outbox: new AbonoEmailOutbox(outbox.directory), sql,
    status: async () => ({ ok: true, response: { email: { status: 'delivered' } } }),
    send: () => assert.fail('already delivered')
  })
  assert.equal(outbox.pending().length, 0)
})

test('runner rejects simultaneous billing and starts emails only after batch finishes', async () => {
  const calls = []
  let finish
  const runner = createAbonoRunner({ runWorker: action => {
    calls.push(action)
    if (action === 'generate') return new Promise(resolve => { finish = resolve })
    return Promise.resolve({})
  } })
  const pending = runner.run('generate', {}, {})
  runner.startEmails()
  assert.deepEqual(calls, ['generate'])
  await assert.rejects(runner.run('generate', {}, {}), /Ya hay un lote/)
  finish({ resultados: [] })
  await pending
  assert.deepEqual(calls, ['generate', 'emails'])
  assert.equal(runner.isGenerating(), false)
})

test('real worker loads the bundled runtime and returns errors without touching ARCA or SQL', async () => {
  const result = await createAbonoRunner().run('invalid-test-action', {}, {})
  assert.equal(result.error, 'abonos_worker_failed')
  assert.match(result.details, /Operacion de abonos invalida/)
})
