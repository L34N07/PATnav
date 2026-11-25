/* One Faculty invoice for 1130/23: April + May 2026. No PDF is generated. */
const fs = require('fs')
const path = require('path')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { postFactura } = require('./arca-api-read-only-client')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const CLIENT = 1130
const POINT = 23
const PRICE = 7500
const QUANTITY = 19
const TOTAL = PRICE * QUANTITY
const FISCAL_DATE = new Date().toISOString().slice(0, 10)
const COVERAGE_END = '2026-05-01'
const REMITO_NUMBERS = [30600, 30638, 30677, 30724, 30762, 30801, 30839, 30874]
const IDEMPOTENCY_KEY = 'PROD-FACULTAD-1130-23-202604-202605-RR8'
const LEDGER_PATH = path.resolve(__dirname, '../../records/facultad-billing-ledger.csv')
const EMIT = process.argv.includes('--emitir')

const sqlString = value => String(value ?? '').replace(/'/g, "''")
const csvValue = value => `"${String(value ?? '').replace(/"/g, '""')}"`
const remitosFacturados = () => `REMITOS: Prefijo: 2 Numeros: ${REMITO_NUMBERS.join(',')}`

function caeDate(value) {
  const raw = String(value || '').trim()
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  throw new Error('ARCA no devolvio vencimiento CAE valido.')
}

function approvalFrom(response) {
  const body = response?.response || {}
  return {
    resultado: body.resultado || body.result || body.Resultado,
    numero: Number(body.cbteNro ?? body.cbte_nro ?? body.numero),
    cae: body.cae || body.CAE,
    vence: body.caeFchVto || body.vencimientoCAE || body.fecha_vencimiento_cae,
    punto: Number(body.ptoVta ?? body.pto_vta),
    tipo: Number(body.cbteTipo ?? body.cbte_tipo),
    observaciones: body.observaciones || [],
    errores: body.errores || []
  }
}

function readSource(sql) {
  const result = sql.queryJson(`
SET NOCOUNT ON;
SELECT (
  SELECT TOP (1) c.razon_social,CAST(c.cuit AS varchar(20)) AS cuit,c.cod_categoria,ci.categoria,ci.tipofactura,CAST(c.tipo_fact_ctacte AS int) AS tipo_fact_ctacte
  FROM dbo.Cliente c LEFT JOIN dbo.CategoriaIva ci ON ci.cod_categoria=c.cod_categoria
  WHERE c.cod_cliente=${CLIENT}
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES
) AS header,
(
  SELECT CAST(m.prefijo_remito AS int) AS prefijo,CAST(m.numero_remito AS int) AS numero,
    CAST(SUM(CASE WHEN mi.cod_item=1 THEN COALESCE(mi.cantidad,0) ELSE 0 END) AS decimal(18,2)) AS x20,
    CAST(SUM(CASE WHEN mi.cod_item=2 THEN COALESCE(mi.cantidad,0) ELSE 0 END) AS decimal(18,2)) AS x10
  FROM dbo.MovFisicos m JOIN dbo.MovFisicosItems mi ON mi.tipo_comprobante=m.tipo_comprobante AND mi.prefijo_remito=m.prefijo_remito AND mi.numero_remito=m.numero_remito
  WHERE m.cod_cliente=${CLIENT} AND m.nro_lugar_entrega=${POINT} AND LTRIM(RTRIM(m.tipo_comprobante))='RR'
    AND m.prefijo_remito=2 AND m.numero_remito IN (${REMITO_NUMBERS.join(',')})
  GROUP BY m.prefijo_remito,m.numero_remito
  ORDER BY m.numero_remito
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS remitos
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`) || {}
  const header = result.header ? JSON.parse(result.header) : null
  const remitos = result.remitos || []
  if (!header || String(header.tipofactura || '').trim().toUpperCase() !== 'B') throw new Error('1130/23 no corresponde a FB.')
  if (remitos.length !== REMITO_NUMBERS.length) throw new Error(`RR incompletos: se esperaban ${REMITO_NUMBERS.length} y se encontraron ${remitos.length}.`)
  const quantity = remitos.reduce((sum, row) => sum + Number(row.x20 || 0), 0)
  const x10 = remitos.reduce((sum, row) => sum + Number(row.x10 || 0), 0)
  if (quantity !== QUANTITY || x10 !== 0) throw new Error(`Los RR no cierran: x20=${quantity}, x10=${x10}.`)
  return header
}

function buildRecord(header, number) {
  return {
    venta: { tipo_comprobante: 'FB', prefijo: 7, numero: number, fecha_operacion: `${FISCAL_DATE}T00:00:00`, fecha_vencimiento: `${COVERAGE_END}T00:00:00`, cod_cliente: CLIENT, nro_lugar_entrega: POINT, tipo_facturacion: Number(header.tipo_fact_ctacte), cae: null, cod_categoria: header.cod_categoria },
    cliente: { cod_cliente: CLIENT, razon_social: header.razon_social, cuit: header.cuit, cod_categoria: header.cod_categoria },
    categoriaIva: { cod_categoria: header.cod_categoria, categoria: header.categoria, tipofactura: header.tipofactura },
    items: [{ orden: 1, cod_item: 1, cantidad: QUANTITY, precio: PRICE, importe: TOTAL, tasa_iva: 21, denominacion: 'ALQUILER - ABRIL Y MAYO 2026' }]
  }
}

function insert(sql, approval) {
  const vence = caeDate(approval.vence)
  return sql.executeWriteBatch(`
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF EXISTS (SELECT 1 FROM dbo.Ventas WITH (UPDLOCK,HOLDLOCK) WHERE tipo_comprobante='FB' AND prefijo=7 AND numero=${approval.numero}) THROW 55100, 'La FB/7 ya existe.', 1;
IF EXISTS (SELECT 1 FROM dbo.Cobros WITH (UPDLOCK,HOLDLOCK) WHERE tipo_comprobante_cobro='FB' AND prefijo_recibo=7 AND numero_recibo=${approval.numero}) THROW 55101, 'El numero FB/7 esta usado por un Cobro.', 1;
INSERT INTO dbo.Ventas (tipo_comprobante,prefijo,numero,fecha_operacion,cod_cliente,nro_lugar_entrega,fecha_vencimiento,remitos_facturados,Mcampo_control,cae,fecha_vencimiento_cae,tipo_facturacion,numero_ci,saca_v)
VALUES ('FB',7,${approval.numero},'${FISCAL_DATE}',${CLIENT},${POINT},'${COVERAGE_END}','${sqlString(remitosFacturados())}',NULL,'${sqlString(approval.cae)}','${vence}',1,NULL,NULL);
INSERT INTO dbo.VentasItems (tipo_comprobante,prefijo,numero,orden,cod_item,cantidad,precio,importe,tasa_iva,litros_abonados)
VALUES ('FB',7,${approval.numero},1,1,${QUANTITY},${PRICE},${TOTAL},21,NULL);
COMMIT TRANSACTION;
SELECT 'FB' AS tipo_comprobante,7 AS prefijo,${approval.numero} AS numero,'${sqlString(approval.cae)}' AS cae,'${vence}' AS fecha_vencimiento_cae FOR JSON PATH, WITHOUT_ARRAY_WRAPPER;
`)
}

function appendLedger(approval) {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true })
  if (!fs.existsSync(LEDGER_PATH)) fs.writeFileSync(LEDGER_PATH, 'fecha_registro;cliente;punto;periodos;remitos;precio_x20;cantidad_x20;total;tipo;prefijo;numero;cae;vencimiento_cae;estado;observaciones\n')
  const row = [new Date().toISOString(), CLIENT, POINT, '2026-04,2026-05', remitosFacturados(), PRICE, QUANTITY, TOTAL, 'FB', 7, approval.numero, approval.cae, caeDate(approval.vence), 'AUTORIZADA', JSON.stringify(approval.observaciones)].map(csvValue).join(';')
  fs.appendFileSync(LEDGER_PATH, `${row}\n`)
}

async function main() {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const header = readSource(sql)
  if (!EMIT) {
    console.log(JSON.stringify({ modo: 'PREVIEW', llama_arca: false, escribe_db: false, cliente: `${CLIENT}/${POINT}`, remitos_facturados: remitosFacturados(), cantidad_x20: QUANTITY, precio_x20: PRICE, total: TOTAL, fecha_operacion: FISCAL_DATE, fecha_vencimiento: COVERAGE_END }, null, 2))
    return
  }
  const preflight = new PendingFiscalPreflight({ sql, representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, ptoVtas: [7], concepto: 1 })
  const expected = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: 7 })
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, concepto: 1, fechaHomologacion: FISCAL_DATE, legacyPriceMode: 'gross' })
  const preview = provider.buildAuthorizationPreview(buildRecord(header, expected.proximoComprobante))
  if (Math.abs(Number(preview.totals.grossTotalDelta || 0)) > 0.05) throw new Error('El total ARCA no cierra.')
  const response = await postFactura({ payload: preview.payload, idempotencyKey: IDEMPOTENCY_KEY })
  const approval = approvalFrom(response)
  if (approval.resultado !== 'A' || approval.numero !== expected.proximoComprobante || approval.punto !== 7 || approval.tipo !== 6 || !approval.cae || !approval.vence) throw new Error(`ARCA no aprobo FB/7-${expected.proximoComprobante}: ${JSON.stringify(response.response)}`)
  const saved = insert(sql, approval)
  appendLedger(approval)
  console.log(JSON.stringify({ resultado: approval.resultado, tipo: 'FB', prefijo: 7, numero: approval.numero, cae: approval.cae, vencimiento_cae: caeDate(approval.vence), total: TOTAL, remitos_facturados: remitosFacturados(), saved, observaciones: approval.observaciones, errores: approval.errores, pdf_generado: false }, null, 2))
}

main().catch(error => { console.error(error instanceof Error ? error.stack || error.message : error); process.exitCode = 1 })
