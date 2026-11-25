const test = require('node:test')
const assert = require('node:assert/strict')
const { FiscalBacklogAuthorizationService } = require('../scripts/arca/fiscal-backlog-authorization-service')
const { PendingFiscalPreflight } = require('../scripts/arca/pending-fiscal-preflight')
const { ensureFiscalTalonarioGuard, syncAuthorizedFiscalTalonarios } = require('../scripts/arca/fiscal-talonario-sync')

function harness({ numbers = [14520, 14521, 14522, 14523, 14524], last = 14520, tipo = 'FA', failSave = false, reject = false, occupied = [] } = {}) {
  const rows = numbers.map((numero, index) => ({ tipo_comprobante: tipo, prefijo: 8, numero, cod_cliente: 2227, nro_lugar_entrega: index + 1, items: 1, total: 9000 }))
  const invoices = new Map([...rows, ...occupied].map(row => [row.numero, {
    venta: { ...row, fecha_operacion: '2026-10-19T13:33:37', fecha_vencimiento: '2026-10-19T00:00:00', cae: null },
    items: [{ cod_item: 1, cantidad: 1, precio: 9000, importe: 9000 }]
  }]))
  const posts = []
  const saved = []
  const sql = { executeWriteBatch: () => [], queryJson: () => [] }
  const repository = { getVenta: key => invoices.get(key.numero)?.venta, getInvoice: key => invoices.get(key.numero) }
  const service = new FiscalBacklogAuthorizationService({
    sql,
    arcaGetUltimoComprobante: async () => ({ ok: true, ultimoComprobante: last, proximoComprobante: last + 1 }),
    arcaPostFactura: async request => {
      posts.push(request)
      if (reject) return { response: { resultado: 'R' } }
      return { response: { resultado: 'A', cbteNro: ++last, ptoVta: 8, cbteTipo: tipo === 'FA' ? 1 : 6, cae: `CAE-${last}`, caeFchVto: '20261101' } }
    }
  })
  service.legacyRepository = repository
  const create = service.createPreflight.bind(service)
  service.createPreflight = series => {
    const preflight = create(series)
    preflight.legacyRepository = repository
    preflight.buildAuthorizationPreview = (invoice, options) => ({ payload: { cbteTipo: tipo === 'FA' ? 1 : 6, source: invoice.venta.numero, point: invoice.venta.nro_lugar_entrega, date: options.fechaEmision } })
    preflight.updateAuthorizedExistingInvoice = operation => {
      if (failSave) throw new Error('SQL unavailable')
      const { original, authorized } = operation
      const invoice = invoices.get(original.numero)
      if (original.numero !== authorized.numero) assert.equal(invoices.has(authorized.numero), false)
      invoices.delete(original.numero)
      invoices.set(authorized.numero, { ...invoice, venta: { ...invoice.venta, numero: authorized.numero, cae: authorized.cae } })
      saved.push(operation)
      return { status: 'ok' }
    }
    return preflight
  }
  return { service, rows, posts, saved, invoices }
}

test('regularizes occupied next numbers before renumbering the reused FA/8 number', async () => {
  const h = harness()
  const result = await h.service.processPending(h.rows)
  assert.deepEqual(h.posts.map(p => p.payload.source), [14521, 14522, 14523, 14524, 14520])
  assert.deepEqual(h.saved.map(p => p.authorized.numero), [14521, 14522, 14523, 14524, 14525])
  assert.equal(h.invoices.get(14525).venta.nro_lugar_entrega, 1)
  assert.equal(result.summary.authorized, 5)
  assert.equal(result.summary.renumeradas, 1)
  assert.equal(result.summary.failed, 0)
  assert.ok(h.saved.every(p => p.authorized.fechaOperacion >= '2026-10-22'))
  assert.equal(h.invoices.get(14525).venta.fecha_vencimiento, '2026-10-19T00:00:00')
})

test('applies the same ordering to FB/8', async () => {
  const h = harness({ numbers: [4787, 4788], last: 4787, tipo: 'FB' })
  const result = await h.service.processPending(h.rows)
  assert.deepEqual(h.saved.map(p => [p.original.numero, p.authorized.numero]), [[4788, 4788], [4787, 4789]])
  assert.equal(result.summary.authorized, 2)
})

test('fills an unoccupied ARCA number without using the local talonario as fiscal counter', async () => {
  const h = harness({ numbers: [14530] })
  const result = await h.service.processPending(h.rows)
  assert.equal(result.summary.authorized, 1)
  assert.equal(h.saved[0].authorized.numero, 14521)
})

test('does not authorize an occupied invoice outside the selected date range', async () => {
  const h = harness({ numbers: [14520], occupied: [{ numero: 14521, cod_cliente: 77, nro_lugar_entrega: 1 }] })
  const result = await h.service.processPending(h.rows)
  assert.equal(h.posts.length, 0)
  assert.equal(result.summary.failed, 1)
  assert.match(result.results[0].error, /77\/1/)
})

test('stops the series after an ARCA rejection or a local save failure', async () => {
  for (const options of [{ reject: true }, { failSave: true }]) {
    const h = harness(options)
    const result = await h.service.processPending(h.rows)
    assert.equal(h.posts.length, 1)
    assert.equal(result.summary.failed, 1)
    assert.equal(result.summary.skipped, 4)
  }
})

test('automatic preflight uses the same queue and date correction as Clientes/Pagos', async t => {
  const h = harness()
  let received
  t.mock.method(FiscalBacklogAuthorizationService.prototype, 'processPending', async (rows, options) => {
    received = { rows, options }
    return h.service.processPending(rows, options)
  })
  // Use the real implementation on the harness, avoiding the prototype mock.
  // The queue is already tested above; here only the entry-point contract matters.
  h.service.processPending = async () => ({ results: [{ ok: true }], talonario: [] })
  const preflight = new PendingFiscalPreflight({ sql: {} })
  preflight.findPendingBefore = () => h.rows
  const result = await preflight.processBefore({ targetDate: '2026-10-22', tipo: 'FA' })
  assert.equal(received.rows, h.rows)
  assert.equal(received.options.fiscalDate, '2026-10-22')
  assert.equal(result.processedCount, 1)
})

test('automatic preflight includes pending invoices created earlier on the billing day', () => {
  let query = ''
  const preflight = new PendingFiscalPreflight({
    sql: { queryJson: sql => { query = sql; return [] } }
  })
  preflight.findPendingBefore({ targetDate: '2026-10-29', tipo: 'FA' })
  assert.match(query, /CONVERT\(date, v\.fecha_operacion\) <= @target/)
  assert.doesNotMatch(query, /CONVERT\(date, v\.fecha_operacion\) < @target/)
})

test('talonario synchronization never assigns a smaller value and retains cancelled/reserved numbers', () => {
  const batches = []
  const sql = { executeWriteBatch: query => { batches.push(query); return [] } }
  ensureFiscalTalonarioGuard(sql)
  syncAuthorizedFiscalTalonarios(sql)
  new PendingFiscalPreflight({ sql }).syncArcaPointEightTalonario({ tipo: 'FA', prefijo: 8, ultimoComprobante: 14520 })
  assert.match(batches[0], /FROM deleted/)
  assert.match(batches[0], /AFTER INSERT, UPDATE, DELETE/)
  assert.match(batches[0], /OR .*IN \('FA', 'FB'\).*prefijo = 8/)
  assert.ok(batches.every(batch => /ELSE (?:t\.)?ult_numero/.test(batch)))
  assert.ok(batches.every(batch => !/THEN a.maximo_autorizado\s+WHEN/.test(batch)))
})

test('SQL Server: cancelling the latest invoice and synchronizing cannot reuse its number', { skip: process.env.PATNAV_TEST_FISCAL_SQL !== '1' }, () => {
  const { PythonOdbcSqlServer } = require('../scripts/arca/local-sql-server')
  const sql = new PythonOdbcSqlServer({ database: 'NAVIERA' })
  const batches = []
  const capture = { executeWriteBatch: query => { batches.push(query); return [] } }
  ensureFiscalTalonarioGuard(capture)
  syncAuthorizedFiscalTalonarios(capture, { tipos: ['FA', 'FB'] })
  new PendingFiscalPreflight({ sql: capture }).syncArcaPointEightTalonario({ tipo: 'FA', prefijo: 8, ultimoComprobante: 14520 })
  const isolate = query => query.replaceAll('dbo.', 'patnav_fiscal_regression.')
  const trigger = isolate(batches[0]).replaceAll("'", "''")
  const sync = isolate(batches[1]).split('COMMIT TRANSACTION;')[0] + 'COMMIT TRANSACTION;'
  const arcaSync = isolate(batches[2]).split('COMMIT TRANSACTION;')[0] + 'COMMIT TRANSACTION;'
  const result = sql.executeWriteBatch(`
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF SCHEMA_ID('patnav_fiscal_regression') IS NOT NULL THROW 53990, 'Test schema already exists.', 1;
EXEC('CREATE SCHEMA patnav_fiscal_regression');
CREATE TABLE patnav_fiscal_regression.Ventas (tipo_comprobante varchar(2), prefijo int, numero int, cae varchar(20));
CREATE TABLE patnav_fiscal_regression.Talonario (tipo_comprobante varchar(2), prefijo int, ult_numero int);
INSERT INTO patnav_fiscal_regression.Talonario VALUES ('FA',8,14520),('FB',8,4787),('NA',8,2);
INSERT INTO patnav_fiscal_regression.Ventas VALUES ('FA',8,14519,'cae19'),('FA',8,14520,'cae20'),('FB',8,4787,'caeB');
EXEC(N'${trigger}');
UPDATE patnav_fiscal_regression.Ventas SET tipo_comprobante='NA', numero=3, cae='caeNC' WHERE tipo_comprobante='FA' AND numero=14520;
${sync}
IF (SELECT ult_numero FROM patnav_fiscal_regression.Talonario WHERE tipo_comprobante='FA')<>14520 THROW 53991, 'Cancellation decreased counter.',1;
INSERT INTO patnav_fiscal_regression.Ventas VALUES ('FA',8,14524,NULL);
${arcaSync}
IF (SELECT ult_numero FROM patnav_fiscal_regression.Talonario WHERE tipo_comprobante='FA')<>14524 THROW 53992, 'ARCA sync lost pending reservation.',1;
DELETE FROM patnav_fiscal_regression.Ventas WHERE tipo_comprobante='FA' AND numero=14524;
UPDATE patnav_fiscal_regression.Ventas SET cae=cae WHERE tipo_comprobante='FA';
${sync}
IF (SELECT ult_numero FROM patnav_fiscal_regression.Talonario WHERE tipo_comprobante='FA')<>14524 THROW 53993, 'Deletion or old invoice edit decreased counter.',1;
IF (SELECT ult_numero FROM patnav_fiscal_regression.Talonario WHERE tipo_comprobante='FB')<>4787 THROW 53994, 'Unrelated series changed.',1;
ROLLBACK TRANSACTION;
SELECT 'ok' AS status FOR JSON PATH, WITHOUT_ARRAY_WRAPPER;
`)
  assert.equal(result.status, 'ok')
})
