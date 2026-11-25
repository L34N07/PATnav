const test = require('node:test')
const assert = require('node:assert/strict')
const { MovementDeletion } = require('../scripts/arca/movement-deletion')
const { MovimientosRepository, MovimientosService } = require('../scripts/arca/movimientos-repository')
const { PythonOdbcSqlServer } = require('../scripts/arca/local-sql-server')

const target = { tipo: 'CI', pref: 0, num: 500, client: 10, location: 1 }
test('receipt-only preview does not require a physical movement', () => {
  const sql = { queryJson: () => ({ owners: [{ cod_cliente: 10, nro_lugar_entrega: 1 }], linkedVentas: [], dependencies: { movfisicos: 0, cobros: 1 } }) }
  assert.equal(new MovementDeletion(sql, target).preview().dependencies.cobros, 1)
})
test('rejects missing records and mixed client ownership', () => {
  assert.throws(() => new MovementDeletion({ queryJson: () => ({ owners: [] }) }, target).preview(), /No hay/)
  assert.throws(() => new MovementDeletion({ queryJson: () => ({ owners: [{ cod_cliente: 11, nro_lugar_entrega: 1 }] }) }, target).preview(), /otro cliente/)
})
test('preview identifies linked fiscal invoices before deletion', () => {
  const repository = new MovimientosRepository({ queryJson: () => ({
    owners: [{ cod_cliente: 10, nro_lugar_entrega: 1 }], movement: {},
    linkedVentas: [{ tipo_comprobante: 'FA', prefijo: 8, numero: 123, cae: 'CAE' }],
    fiscalLinkedVentas: [{ tipo_comprobante: 'FA', prefijo: 8, numero: 123, cae: 'CAE' }]
  }) })
  const service = new MovimientosService({ repository })
  const result = service.previewDeleteMovement({ tipoComprobante: 'CI', numero: 500, codCliente: 10, nroLugarEntrega: 1 })
  assert.equal(result.blocked, true)
  assert.match(result.blockReason, /nota de credito/)
})
test('deletion executes its locked validation once without a second preview', () => {
  let previews = 0
  let executions = 0
  const repository = new MovimientosRepository({
    queryJson: () => { previews += 1; return {} },
    executeWriteBatch: () => { executions += 1; return { status: 'ok' } }
  })
  const service = new MovimientosService({ repository })
  const result = service.deleteMovement({ tipoComprobante: 'CI', numero: 500, codCliente: 10, nroLugarEntrega: 1 })
  assert.equal(result.status, 'ok')
  assert.equal(executions, 1)
  assert.equal(previews, 0)
})

const enabled = process.env.PATNAV_TEST_DELETE_SQL === '1'
let serial = 0
function runSqlCase(fixture, checks, { expectedError, previewCheck = '', deleteCategories } = {}) {
  const schema = `patnav_delete_test_${process.pid}_${++serial}`
  const sql = new PythonOdbcSqlServer({ database: 'NAVIERA' })
  let previewSql
  const capture = {
    queryJson: query => { previewSql = query; return { owners: [{ cod_cliente: 10, nro_lugar_entrega: 1 }] } },
    executeWriteBatch: query => query
  }
  const deletion = new MovementDeletion(capture, { ...target, deleteCategories })
  deletion.preview()
  const deleteSql = deletion.execute()
  const isolate = (query, start) => {
    const index = query.indexOf(start)
    assert.ok(index >= 0)
    const result = query.slice(0,index) + 'SELECT @out=(' + query.slice(index).trim().replace(/;$/, '') + ');'
    return result.replaceAll('dbo.', `${schema}.`).replaceAll("'", "''")
  }
  const tables = ['MovFisicos','MovFisicosItems','MovFisicosEquipos','Ventas','VentasItems','Cobros','CobrosAplicados','Retenciones','CobrosImportes','Cliente','Item']
  const keys = { Ventas: 'tipo_comprobante,prefijo,numero', Cobros: 'tipo_comprobante_cobro,prefijo_recibo,numero_recibo', MovFisicos: 'tipo_comprobante,prefijo_remito,numero_remito' }
  const children = [['VentasItems','Ventas',keys.Ventas],['CobrosAplicados','Ventas',keys.Ventas],['CobrosAplicados','Cobros',keys.Cobros],['Retenciones','Cobros',keys.Cobros],['CobrosImportes','Cobros',keys.Cobros],['MovFisicosItems','MovFisicos',keys.MovFisicos],['MovFisicosEquipos','MovFisicos',keys.MovFisicos]]
  const result = sql.executeWriteBatch(`SET NOCOUNT ON; SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRANSACTION;
EXEC('CREATE SCHEMA ${schema}');
${tables.map(table => `SELECT TOP(0) * INTO ${schema}.${table} FROM dbo.${table};`).join('\n')}
${Object.entries(keys).map(([table, columns]) => `ALTER TABLE ${schema}.${table} ADD PRIMARY KEY(${columns});`).join('\n')}
${children.map(([child,parent,columns]) => `ALTER TABLE ${schema}.${child} ADD FOREIGN KEY(${columns}) REFERENCES ${schema}.${parent}(${keys[parent]});`).join('\n')}
${fixture.replaceAll('dbo.', `${schema}.`)}
DECLARE @preview nvarchar(max);
EXEC sys.sp_executesql N'${isolate(previewSql, 'SELECT\n  JSON_QUERY')}',N'@out nvarchar(max) OUTPUT',@out=@preview OUTPUT;
${previewCheck}
DECLARE @result nvarchar(max);
EXEC sys.sp_executesql N'${isolate(deleteSql, "SELECT 'ok'")}',N'@out nvarchar(max) OUTPUT',@out=@result OUTPUT;
${checks.replaceAll('dbo.', `${schema}.`)}
${expectedError ? "THROW 53999,'Expected rejection did not happen.',1;" : ''}
ROLLBACK TRANSACTION;
SELECT @result;
END TRY
BEGIN CATCH
  DECLARE @err int=ERROR_NUMBER();
  IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
  ${expectedError ? `IF @err=${expectedError} SELECT 'expected_error' status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER; ELSE THROW;` : 'THROW;'}
END CATCH;`)
  assert.equal(result.status, expectedError ? 'expected_error' : 'ok')
  return result
}
const sale = (num, type = 'CI', client = 10) => `INSERT INTO dbo.Ventas(tipo_comprobante,prefijo,numero,cod_cliente,nro_lugar_entrega,fecha_operacion,fecha_vencimiento,Mcampo_control) VALUES('${type}',0,${num},${client},1,'20261020','20261020','P');
INSERT INTO dbo.VentasItems(tipo_comprobante,prefijo,numero,orden,cod_item,cantidad,precio,importe,tasa_iva) VALUES('${type}',0,${num},1,1,1,100,100,21);`
const receipt = (num, client = 10) => `INSERT INTO dbo.Cobros(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,cod_cliente,nro_lugar_entrega,fecha_recibo) VALUES('CI',0,${num},${client},1,'20261020');`
const application = (receipt, invoice) => `INSERT INTO dbo.CobrosAplicados(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,tipo_comprobante,prefijo,numero,importe_aplicado) VALUES('CI',0,${receipt},'CI',0,${invoice},100);`

test('SQL: receipt-only CI removes all its payments and reopens paid invoices', { skip: !enabled }, () => {
  const result = runSqlCase(sale(900) + sale(901) + receipt(500) + application(500,900) + application(500,901) + `
INSERT INTO dbo.Retenciones(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,importe,fecha_registro) VALUES('CI',0,500,10,SYSDATETIME());
INSERT INTO dbo.CobrosImportes VALUES('CI',0,500,200,190,10,SYSDATETIME());`, `
IF EXISTS(SELECT 1 FROM dbo.Cobros) OR EXISTS(SELECT 1 FROM dbo.CobrosAplicados) THROW 53980,'Receipts not deleted.',1;
IF (SELECT COUNT(*) FROM dbo.Ventas WHERE Mcampo_control IS NULL)<>2 THROW 53981,'Invoices not reopened.',1;`, {
    previewCheck: "IF JSON_VALUE(@preview,'$.dependencies.movfisicos')<>'0' OR JSON_VALUE(@preview,'$.dependencies.cobros_aplicados')<>'2' THROW 53982,'Preview mismatch.',1;"
  })
  assert.equal(result.cobros_eliminados,1)
  assert.equal(result.retenciones_eliminadas,1)
  assert.equal(result.ventas_eliminadas,0)
})
test('SQL: sale-only CI deletes sale/items and preserves unrelated payments in a shared receipt', { skip: !enabled }, () => {
  const result = runSqlCase(sale(500) + sale(900) + receipt(600) + application(600,500) + application(600,900), `
IF EXISTS(SELECT 1 FROM dbo.Ventas WHERE numero=500) THROW 53980,'Sale remains.',1;
IF (SELECT COUNT(*) FROM dbo.Cobros)<>1 OR (SELECT COUNT(*) FROM dbo.CobrosAplicados WHERE numero=900)<>1 THROW 53981,'Unrelated payment removed.',1;`)
  assert.equal(result.ventas_eliminadas,1)
  assert.equal(result.cobros_eliminados,0)
  assert.equal(result.cobros_aplicados_eliminados,1)
})
test('SQL: combined movement, sale, receipt and equipment are deleted together', { skip: !enabled }, () => {
  const result = runSqlCase(sale(500) + receipt(500) + application(500,500) + `
INSERT INTO dbo.MovFisicos(tipo_comprobante,prefijo_remito,numero_remito,fecha_remito,cod_cliente,nro_lugar_entrega) VALUES('CI',0,500,'20261020',10,1);
INSERT INTO dbo.MovFisicosItems(tipo_comprobante,prefijo_remito,numero_remito,nro_orden,cod_item,cantidad) VALUES('CI',0,500,1,1,2);
INSERT INTO dbo.MovFisicosEquipos VALUES('CI',0,500,1,123,1);`, `
IF EXISTS(SELECT 1 FROM dbo.MovFisicos) OR EXISTS(SELECT 1 FROM dbo.Ventas) OR EXISTS(SELECT 1 FROM dbo.Cobros) THROW 53980,'Incomplete deletion.',1;`)
  assert.equal(result.movfisicos_eliminados,1)
  assert.equal(result.movfisicos_items_eliminados,1)
  assert.equal(result.movfisicos_equipos_eliminados,1)
})
test('SQL: payment linked only through numero_ci is found without a physical movement', { skip: !enabled }, () => {
  const result = runSqlCase(sale(900) + receipt(600) + application(600,900) + 'UPDATE dbo.CobrosAplicados SET numero_ci=500;', '')
  assert.equal(result.cobros_eliminados,1)
  assert.equal(result.ventas_eliminadas,0)
})
test('SQL: deleting a CI receipt does not delete the fiscal invoice it paid', { skip: !enabled }, () => {
  const result = runSqlCase(sale(900,'FA') + receipt(500) + `
INSERT INTO dbo.CobrosAplicados(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,tipo_comprobante,prefijo,numero,importe_aplicado) VALUES('CI',0,500,'FA',0,900,100);`, `
IF NOT EXISTS(SELECT 1 FROM dbo.Ventas WHERE tipo_comprobante='FA' AND numero=900 AND Mcampo_control IS NULL) THROW 53980,'Fiscal invoice not preserved.',1;`)
  assert.equal(result.ventas_eliminadas,0)
  assert.equal(result.cobros_eliminados,1)
})
test('SQL: foreign client, missing CI and linked fiscal sale are rejected transactionally', { skip: !enabled }, () => {
  runSqlCase(receipt(500,11),'',{ expectedError: 52014 })
  runSqlCase('','',{ expectedError: 52009 })
  runSqlCase(sale(900,'FA') + 'UPDATE dbo.Ventas SET numero_ci=500;', '', { expectedError: 52010 })
})

test('empty or invalid category selections never fall back to deleting everything', () => {
  for (const deleteCategories of [[], null, false, 'ventas', ['invalid'], ['ventas', 'invalid']]) {
    assert.throws(() => new MovementDeletion({}, { ...target, deleteCategories }), /Seleccione al menos/)
  }
  assert.deepEqual([...new MovementDeletion({}, target).categories], ['ventas','movimientos','cobros'])
})

test('repository forwards selected categories to both preview and execution', () => {
  const repository = new MovimientosRepository({})
  const deletion = repository.buildMovementDeletion({ tipoComprobante: 'CI', numero: 500, codCliente: 10, nroLugarEntrega: 1, deleteCategories: ['cobros'] })
  assert.deepEqual([...deletion.categories], ['cobros'])
})

test('SQL: all seven nonempty category combinations preserve unselected records', { skip: !enabled }, () => {
  for (let mask=1; mask<8; mask++) {
    const ventas = Boolean(mask & 1)
    const movimientos = Boolean(mask & 2)
    const cobros = Boolean(mask & 4)
    const deleteCategories = ['ventas','movimientos','cobros'].filter((_,i) => mask & (1 << i))
    const result = runSqlCase(sale(500) + receipt(500) + application(500,500) + `
INSERT INTO dbo.MovFisicos(tipo_comprobante,prefijo_remito,numero_remito,fecha_remito,cod_cliente,nro_lugar_entrega) VALUES('CI',0,500,'20261020',10,1);
INSERT INTO dbo.MovFisicosItems(tipo_comprobante,prefijo_remito,numero_remito,nro_orden,cod_item,cantidad) VALUES('CI',0,500,1,1,2);
INSERT INTO dbo.Retenciones(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,importe,fecha_registro) VALUES('CI',0,500,10,SYSDATETIME());`, `
IF (SELECT COUNT(*) FROM dbo.Ventas)<>${ventas ? 0 : 1} THROW 53980,'Unexpected sale deletion.',1;
IF (SELECT COUNT(*) FROM dbo.Cobros)<>${cobros ? 0 : 1} THROW 53981,'Unexpected receipt deletion.',1;
IF (SELECT COUNT(*) FROM dbo.MovFisicos)<>${movimientos ? 0 : 1} THROW 53982,'Unexpected physical deletion.',1;
IF (SELECT COUNT(*) FROM dbo.Retenciones)<>${cobros ? 0 : 1} THROW 53983,'Unexpected retention deletion.',1;`, {
      deleteCategories,
      previewCheck: `IF JSON_VALUE(@preview,'$.dependencies.ventas')<>'${ventas ? 1 : 0}' OR JSON_VALUE(@preview,'$.dependencies.movfisicos')<>'${movimientos ? 1 : 0}' OR JSON_VALUE(@preview,'$.dependencies.cobros')<>'${cobros ? 1 : 0}' OR JSON_VALUE(@preview,'$.dependencies.cobros_aplicados')<>'${ventas || cobros ? 1 : 0}' THROW 53984,'Preview scope mismatch.',1;`
    })
    assert.equal(result.ventas_eliminadas, ventas ? 1 : 0)
    assert.equal(result.movfisicos_eliminados, movimientos ? 1 : 0)
    assert.equal(result.cobros_eliminados, cobros ? 1 : 0)
    assert.equal(result.cobros_aplicados_eliminados, ventas || cobros ? 1 : 0)
  }
})

test('SQL: selecting a category without matching records is rejected', { skip: !enabled }, () => {
  runSqlCase(sale(500), '', { deleteCategories: ['cobros'], expectedError: 52015 })
})

test('SQL: receipt-only selection can preserve a fiscal sale linked to the same CI', { skip: !enabled }, () => {
  const result = runSqlCase(sale(900,'FA') + receipt(500) + `
UPDATE dbo.Ventas SET numero_ci=500;
INSERT INTO dbo.CobrosAplicados(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,tipo_comprobante,prefijo,numero,importe_aplicado) VALUES('CI',0,500,'FA',0,900,100);`, `
IF NOT EXISTS(SELECT 1 FROM dbo.Ventas WHERE numero=900 AND Mcampo_control IS NULL) THROW 53980,'Fiscal sale not preserved.',1;`, { deleteCategories: ['cobros'] })
  assert.equal(result.cobros_eliminados,1)
  assert.equal(result.ventas_eliminadas,0)
})
