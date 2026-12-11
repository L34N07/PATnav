const test = require('node:test')
const assert = require('node:assert/strict')
const { authorizeBatch, parsedRemitos } = require('../scripts/arca/bill-facultad-june-july-2026')

function harness() {
  const plan = { batch: 'TEST', invoices: [1, 2].map(sequence => ({ sequence, cliente: 1130, punto: sequence, orden: 1, totalDocumentos: 1, cantidad: 2, total: 17000 })) }
  const journal = { entries: [] }, posts = [], saves = [], durable = []
  const args = { plan, journal,
    persist: state => durable.push(JSON.parse(JSON.stringify(state))),
    preflight: async () => ({ proximoComprobante: 100 + posts.length }),
    buildPreview: (invoice, number) => ({ payload: { environment: 'produccion', source: invoice.sequence, number }, warnings: [], totals: { grossTotalDelta: 0, legacyGrossTotal: invoice.total, arcaEstimatedGrossTotal: invoice.total } }),
    post: async request => { posts.push(request); return { ok: true, statusCode: 200, response: { resultado: 'A', cbteNro: request.payload.number, ptoVta: 7, cbteTipo: 6, cae: '12345678901234', caeFchVto: '20261209' } } },
    save: async (invoice, approval) => saves.push([invoice.sequence, approval.numero]), ledger: async () => {}, progress: () => {}
  }
  return { args, journal, posts, saves, durable }
}

test('persists every authorization before SQL writes and preserves the approved order', async () => {
  const h = harness()
  h.args.save = async (invoice, approval) => {
    const recorded = h.durable.at(-1).entries.find(e => e.sequence === invoice.sequence)
    assert.equal(recorded.status, 'APPROVED')
    assert.equal(recorded.approval.cae, approval.cae)
    h.saves.push(invoice.sequence)
  }
  await authorizeBatch(h.args)
  assert.deepEqual(h.saves, [1, 2])
  assert.equal(h.journal.entries.every(e => e.status === 'SAVED'), true)
})

test('resumes an approved invoice after a SQL failure without authorizing it again', async () => {
  const h = harness()
  const save = h.args.save
  h.args.save = async () => { throw new Error('SQL temporarily unavailable') }
  await assert.rejects(authorizeBatch(h.args), /SQL temporarily/)
  assert.equal(h.posts.length, 1)
  assert.equal(h.journal.entries[0].status, 'APPROVED')
  h.args.save = save
  await authorizeBatch(h.args)
  assert.equal(h.posts.length, 2, 'only the second invoice needs a new authorization')
  assert.deepEqual(h.saves, [[1, 100], [2, 101]])
})

test('uses the same payload and idempotency key after an uncertain network response', async () => {
  const h = harness()
  const post = h.args.post
  let lostRequest
  h.args.post = async request => { lostRequest = structuredClone(request); throw new Error('network response lost') }
  await assert.rejects(authorizeBatch(h.args), /network response lost/)
  assert.equal(h.journal.entries[0].status, 'REQUESTED')
  h.args.post = async request => { if (!h.posts.length) assert.deepEqual(request, lostRequest); return post(request) }
  await authorizeBatch(h.args)
  assert.equal(h.posts.length, 2)
})

test('stops the batch after rejection and retains the response for review', async () => {
  const h = harness()
  h.args.post = async request => { h.posts.push(request); return { ok: true, statusCode: 200, response: { resultado: 'R', errores: ['rejected'] } } }
  await assert.rejects(authorizeBatch(h.args), /no aprobo/)
  assert.equal(h.journal.entries[0].status, 'REJECTED')
  assert.equal(h.saves.length, 0)
  await assert.rejects(authorizeBatch(h.args), /requiere revisar/)
  assert.equal(h.posts.length, 1)
})

test('retains a mismatched approval and stops without saving or issuing another invoice', async () => {
  const h = harness(), post = h.args.post
  h.args.post = async request => { const response = await post(request); response.response.cbteNro = 999; return response }
  await assert.rejects(authorizeBatch(h.args), /identidad esperada/)
  assert.equal(h.journal.entries[0].status, 'INVALID_APPROVAL')
  assert.equal(h.journal.entries[0].approval.numero, 999)
  assert.equal(h.saves.length, 0)
  assert.equal(h.posts.length, 1)
})

test('an occupied fiscal number stops before any authorization request', async () => {
  const h = harness()
  h.args.preflight = async () => { throw new Error('occupied number') }
  await assert.rejects(authorizeBatch(h.args), /occupied number/)
  assert.equal(h.posts.length, 0)
  assert.equal(h.journal.entries.length, 0)
})

test('matches complete remito numbers together with their prefixes, including accented labels', () => {
  assert.deepEqual(parsedRemitos('REMITOS: Prefijo: 2 Números: 123,1234 // Prefijo: 3 Numeros: 123'), ['2/123', '2/1234', '3/123'])
  assert.throws(() => parsedRemitos('unknown format'), /no se puede interpretar/)
})


test('credit notes use their own fiscal type and the original invoice idempotency key', async () => {
  const h = harness(), post = h.args.post
  h.args.expectedType = 8
  h.args.idempotencyKeyFor = invoice => `PROD-NC-FB-7-${invoice.sequence}`
  h.args.post = async request => { const result = await post(request); result.response.cbteTipo = 8; return result }
  await authorizeBatch(h.args)
  assert.deepEqual(h.posts.map(request => request.idempotencyKey), ['PROD-NC-FB-7-1', 'PROD-NC-FB-7-2'])
  assert.ok(h.journal.entries.every(entry => entry.approval.tipo === 8 && entry.status === 'SAVED'))
})

test('a correction refuses both partial and repeated remitos before authorization', () => {
  const { assertWholeRemitos } = require('../scripts/arca/correct-facultad-whole-remitos-2026')
  const points = [{ cliente: 1130, punto: 1, remitos: [{ prefijo: 2, numero: 30983, contenidos20: 12 }] }]
  const partial = { cliente: 1130, punto: 1, cantidad: 11, total: 93500, remitos: [{ prefijo: 2, numero: 30983, contenidos20: 11 }] }
  assert.throws(() => assertWholeRemitos(points, [partial]), /Remito fraccionado/)
  const whole = { ...partial, cantidad: 12, total: 102000, remitos: [{ prefijo: 2, numero: 30983, contenidos20: 12 }] }
  assertWholeRemitos(points, [whole])
  assert.throws(() => assertWholeRemitos(points, [whole, whole]), /Remito repetido/)
})
