const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
require('./dotenv-loader')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { FiscalBacklogAuthorizationService } = require('./fiscal-backlog-authorization-service')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getUltimoComprobante, postFactura } = require('./arca-api-read-only-client')

const expected = [
  [14520, 2227, 1, 18000],
  [14521, 2227, 2, 27000],
  [14522, 332, 1, 9000],
  [14523, 2683, 1, 18000],
  [14524, 761, 1, 18000]
]

function snapshot(sql) {
  const result = {}
  const filters = {
    Ventas: "tipo_comprobante='FA' AND prefijo=8 AND numero BETWEEN 14520 AND 14525",
    VentasItems: "tipo_comprobante='FA' AND prefijo=8 AND numero BETWEEN 14520 AND 14525",
    Cobros: "tipo_comprobante_cobro='FA' AND prefijo_recibo=8 AND numero_recibo BETWEEN 14520 AND 14525",
    CobrosAplicados: "(tipo_comprobante='FA' AND prefijo=8 AND numero BETWEEN 14520 AND 14525) OR (tipo_comprobante_cobro='FA' AND prefijo_recibo=8 AND numero_recibo BETWEEN 14520 AND 14525)",
    MovFisicos: "(tipo_comprobante='FA' AND prefijo_remito=8 AND numero_remito BETWEEN 14520 AND 14525) OR (tipo_comprobante='CI' AND prefijo_remito=0 AND numero_remito IN(469111,468827,468995,468844,468919))",
    MovFisicosItems: "(tipo_comprobante='FA' AND prefijo_remito=8 AND numero_remito BETWEEN 14520 AND 14525) OR (tipo_comprobante='CI' AND prefijo_remito=0 AND numero_remito IN(469111,468827,468995,468844,468919))",
    MovFisicosEquipos: "tipo_comprobante='FA' AND prefijo_remito=8 AND numero_remito BETWEEN 14520 AND 14525",
    Talonario: "tipo_comprobante IN('FA','FB') AND prefijo=8"
  }
  for (const [table, filter] of Object.entries(filters)) {
    result[table] = sql.queryJson(`SELECT * FROM dbo.${table} WHERE ${filter} FOR JSON PATH, INCLUDE_NULL_VALUES;`) || []
  }
  result.trigger = sql.queryJson("SELECT name,OBJECT_DEFINITION(object_id) AS definition FROM sys.triggers WHERE name='trg_Ventas_SincronizarTalonarioFiscal' FOR JSON PATH;")
  return result
}

function verifyMigrationRollback(sql) {
  const capture = { queryJson: query => sql.queryJson(query), executeWriteBatch: query => query }
  const preflight = new PendingFiscalPreflight({ sql: capture })
  const query = preflight.updateAuthorizedExistingInvoice({
    original: { tipo: 'FA', prefijo: 8, numero: 14520 },
    authorized: { tipo: 'FA', prefijo: 8, numero: 14525, cae: 'TEST-ROLLBACK', caeFchVto: '2026-11-01', fechaOperacion: '2026-10-22' }
  })
  return sql.executeWriteBatch(query.split('COMMIT TRANSACTION;')[0] + `
IF NOT EXISTS(SELECT 1 FROM Ventas WHERE tipo_comprobante='FA' AND prefijo=8 AND numero=14525 AND cod_cliente=2227 AND nro_lugar_entrega=1 AND numero_ci=469111 AND fecha_vencimiento='20261021')
  THROW 53995,'Incorrect invoice migration.',1;
IF NOT EXISTS(SELECT 1 FROM CobrosAplicados WHERE tipo_comprobante='FA' AND prefijo=8 AND numero=14525 AND tipo_comprobante_cobro='FA' AND prefijo_recibo=8 AND numero_recibo=14525 AND importe_aplicado=18000 AND numero_ci=469111)
  THROW 53996,'Incorrect payment migration.',1;
IF NOT EXISTS(SELECT 1 FROM Cobros WHERE tipo_comprobante_cobro='FA' AND prefijo_recibo=8 AND numero_recibo=14525 AND cod_cliente=2227 AND nro_lugar_entrega=1)
  THROW 53997,'Incorrect receipt migration.',1;
ROLLBACK TRANSACTION;
SELECT 'migration_rolled_back' AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;
`)
}

async function main() {
  const apply = process.argv.includes('--apply')
  const sql = new PythonOdbcSqlServer({ database: 'NAVIERA' })
  const directory = path.resolve(__dirname, '../../records/fiscal-fa8-2026-10-22')
  fs.mkdirSync(directory, { recursive: true })
  const write = (name, value) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  const service = new FiscalBacklogAuthorizationService({ sql })
  const rows = service.findPending({ desde: '2026-10-19', hasta: '2026-10-21' })
    .filter(row => row.tipo_comprobante === 'FA' && row.prefijo === 8 && expected.some(([number]) => row.numero === number))
  assert.deepEqual(rows.map(row => [row.numero, row.cod_cliente, row.nro_lugar_entrega, row.total]).sort((a, b) => a[0] - b[0]), expected)
  const last = await getUltimoComprobante({ environment: 'produccion', apiKey: process.env.ARCA_API_KEY_PROD, ptoVta: 8, cbteTipo: 1 })
  assert.equal(last.ok, true)
  assert.equal(last.ultimoComprobante, 14520)
  const before = snapshot(sql)
  const check = verifyMigrationRollback(sql)
  assert.deepEqual(snapshot(sql), before)
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'check_only', pending: rows, arca: last, migration: check }, null, 2))
  if (!apply) return
  write('before.json', before)
  write('arca-before.json', last)
  let sequence = 0
  service.arcaPostFactura = async request => {
    const prefix = String(++sequence).padStart(2, '0')
    write(`${prefix}-request.json`, request)
    const response = await postFactura(request)
    write(`${prefix}-response.json`, response)
    console.log(JSON.stringify({ authorization: prefix, response }))
    return response
  }
  const result = await service.processPending(rows)
  write('result.json', result)
  write('after.json', snapshot(sql))
  console.log(JSON.stringify(result, null, 2))
  assert.equal(result.summary.failed, 0)
  assert.equal(result.summary.authorized, 5)
}

main().catch(error => { console.error(error); process.exitCode = 1 })
