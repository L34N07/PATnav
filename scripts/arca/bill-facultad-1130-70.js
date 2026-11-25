/*
 * One-off Faculty billing for 1130/70. It creates no PDF.
 * Preview: node scripts/arca/bill-facultad-1130-70.js
 * Emit:    node scripts/arca/bill-facultad-1130-70.js --emitir
 */

const fs = require('fs')
const path = require('path')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { postFactura } = require('./arca-api-read-only-client')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const CLIENT = 1130
const POINT = 70
const PRICE = 7500
const QUANTITY = 4
const TOTAL = PRICE * QUANTITY
const COVERAGE_END = '2026-05-01'
const FISCAL_DATE = new Date().toISOString().slice(0, 10)
const REMITOS = [
  { prefijo: 1, numero: 31403, fecha: '2026-02-05' },
  { prefijo: 1, numero: 31546, fecha: '2026-03-12' },
  { prefijo: 1, numero: 31717, fecha: '2026-04-24' },
  { prefijo: 1, numero: 31836, fecha: '2026-05-21' }
]
const IDEMPOTENCY_KEY = 'PROD-FACULTAD-1130-70-202602-202605-RR4'
const LEDGER_PATH = path.resolve(__dirname, '../../records/facultad-billing-ledger.csv')
const EMIT = process.argv.includes('--emitir')

function sqlString(value) {
  return String(value ?? '').replace(/'/g, "''")
}

function csvValue(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function forJson(query) {
  return `SET NOCOUNT ON; SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED; ${query}`
}

function remitosFacturados() {
  return `REMITOS: Prefijo: 1 Numeros: ${REMITOS.map(remito => remito.numero).join(',')}`
}

function normalizeCaeDate(value) {
  const raw = String(value || '').trim()
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  throw new Error('ARCA no devolvio una fecha de vencimiento de CAE valida.')
}

function approvalFrom(response) {
  const body = response?.response || {}
  return {
    resultado: body.resultado || body.result || body.Resultado,
    cbteNro: Number(body.cbteNro ?? body.cbte_nro ?? body.numero),
    cae: body.cae || body.CAE,
    caeFchVto: body.caeFchVto || body.vencimientoCAE || body.fecha_vencimiento_cae,
    ptoVta: Number(body.ptoVta ?? body.pto_vta),
    cbteTipo: Number(body.cbteTipo ?? body.cbte_tipo),
    observaciones: body.observaciones || [],
    errores: body.errores || []
  }
}

function buildInvoiceRecord(header, number) {
  return {
    venta: {
      tipo_comprobante: 'FB', prefijo: 7, numero: number,
      fecha_operacion: `${FISCAL_DATE}T00:00:00`, fecha_vencimiento: `${COVERAGE_END}T00:00:00`,
      cod_cliente: CLIENT, nro_lugar_entrega: POINT, tipo_facturacion: Number(header.tipo_fact_ctacte),
      cae: null, cod_categoria: header.cod_categoria
    },
    cliente: { cod_cliente: CLIENT, razon_social: header.razon_social, cuit: header.cuit, cod_categoria: header.cod_categoria },
    categoriaIva: { cod_categoria: header.cod_categoria, categoria: header.categoria, tipofactura: header.tipofactura },
    lugarEntrega: { email: header.email },
    items: [{
      orden: 1, cod_item: 1, cantidad: QUANTITY, precio: PRICE, importe: TOTAL, tasa_iva: 21,
      denominacion: 'ALQUILER - FEBRERO A MAYO 2026'
    }]
  }
}

function readAndValidate(sql) {
  const result = sql.queryJson(forJson(`
SELECT (
  SELECT TOP (1)
    CAST(c.cod_cliente AS int) AS cod_cliente, CAST(le.nro_lugar_entrega AS int) AS punto,
    NULLIF(LTRIM(RTRIM(c.razon_social)), '') AS razon_social, CAST(c.cuit AS varchar(20)) AS cuit,
    NULLIF(LTRIM(RTRIM(c.cod_categoria)), '') AS cod_categoria,
    NULLIF(LTRIM(RTRIM(ci.categoria)), '') AS categoria,
    NULLIF(LTRIM(RTRIM(ci.tipofactura)), '') AS tipofactura,
    CAST(c.tipo_fact_ctacte AS int) AS tipo_fact_ctacte, NULLIF(LTRIM(RTRIM(le.email)), '') AS email
  FROM dbo.Cliente AS c
  INNER JOIN dbo.LugarEntrega AS le ON le.cod_cliente=c.cod_cliente
  LEFT JOIN dbo.CategoriaIva AS ci ON ci.cod_categoria=c.cod_categoria
  WHERE c.cod_cliente=${CLIENT} AND le.nro_lugar_entrega=${POINT}
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES
) AS header,
(
  SELECT CAST(m.prefijo_remito AS int) AS prefijo, CAST(m.numero_remito AS int) AS numero,
    CONVERT(varchar(10),m.fecha_remito,23) AS fecha,
    CAST(SUM(CASE WHEN mi.cod_item=1 THEN COALESCE(mi.cantidad,0) ELSE 0 END) AS decimal(18,2)) AS contenidos_20,
    CAST(SUM(CASE WHEN mi.cod_item=2 THEN COALESCE(mi.cantidad,0) ELSE 0 END) AS decimal(18,2)) AS contenidos_10
  FROM dbo.MovFisicos AS m
  INNER JOIN dbo.MovFisicosItems AS mi ON mi.tipo_comprobante=m.tipo_comprobante AND mi.prefijo_remito=m.prefijo_remito AND mi.numero_remito=m.numero_remito
  WHERE m.cod_cliente=${CLIENT} AND m.nro_lugar_entrega=${POINT} AND LTRIM(RTRIM(m.tipo_comprobante))='RR'
    AND m.prefijo_remito=1 AND m.numero_remito IN (${REMITOS.map(remito => remito.numero).join(',')})
  GROUP BY m.prefijo_remito,m.numero_remito,m.fecha_remito
  ORDER BY m.fecha_remito,m.numero_remito
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS remitos,
(
  SELECT LTRIM(RTRIM(v.tipo_comprobante)) AS tipo, CAST(v.prefijo AS int) AS prefijo, CAST(v.numero AS int) AS numero,
    NULLIF(LTRIM(RTRIM(v.cae)), '') AS cae,
    CONVERT(varchar(max),v.remitos_facturados) AS remitos_facturados
  FROM dbo.Ventas AS v
  WHERE v.cod_cliente=${CLIENT}
    AND (${REMITOS.map(remito => `CONVERT(varchar(max),v.remitos_facturados) LIKE '%${remito.numero}%'`).join(' OR ')})
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS invoices_with_remitos
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`)) || {}

  const header = result.header ? JSON.parse(result.header) : null
  const remitos = result.remitos || []
  const invoicesWithRemitos = result.invoices_with_remitos || []
  if (!header) throw new Error('No existe cliente/punto 1130/70.')
  if (String(header.tipofactura || '').trim().toUpperCase() !== 'B') throw new Error('1130/70 no corresponde a FB segun CategoriaIva.')
  if (remitos.length !== REMITOS.length) throw new Error(`Se esperaban ${REMITOS.length} RR y se encontraron ${remitos.length}.`)
  const actualNumbers = remitos.map(remito => Number(remito.numero)).sort((left, right) => left - right)
  const expectedNumbers = REMITOS.map(remito => remito.numero).sort((left, right) => left - right)
  if (actualNumbers.some((number, index) => number !== expectedNumbers[index])) throw new Error('Los RR encontrados no coinciden con la seleccion.')
  const quantity = remitos.reduce((sum, remito) => sum + Number(remito.contenidos_20 || 0), 0)
  const contents10 = remitos.reduce((sum, remito) => sum + Number(remito.contenidos_10 || 0), 0)
  if (quantity !== QUANTITY || contents10 !== 0) throw new Error(`Los RR no cierran: x20=${quantity}, x10=${contents10}.`)
  if (invoicesWithRemitos.length) throw new Error('Al menos un RR seleccionado ya figura en Ventas.remitos_facturados.')
  return { header, remitos }
}

function insertAuthorizedInvoice(sql, { number, cae, caeFchVto }) {
  return sql.executeWriteBatch(`
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF EXISTS (SELECT 1 FROM dbo.Ventas WITH (UPDLOCK,HOLDLOCK) WHERE tipo_comprobante='FB' AND prefijo=7 AND numero=${number})
  THROW 55000, 'La FB/7 autorizada ya existe en Ventas.', 1;
IF EXISTS (SELECT 1 FROM dbo.Cobros WITH (UPDLOCK,HOLDLOCK) WHERE tipo_comprobante_cobro='FB' AND prefijo_recibo=7 AND numero_recibo=${number})
  THROW 55001, 'El numero FB/7 autorizado ya esta usado por un Cobro.', 1;
IF EXISTS (
  SELECT 1 FROM dbo.Ventas WITH (UPDLOCK,HOLDLOCK)
  WHERE cod_cliente=${CLIENT}
    AND (${REMITOS.map(remito => `CONVERT(varchar(max),remitos_facturados) LIKE '%${remito.numero}%'`).join(' OR ')})
)
  THROW 55002, 'Uno de los RR ya fue facturado mientras se solicitaba el CAE.', 1;
INSERT INTO dbo.Ventas
(tipo_comprobante,prefijo,numero,fecha_operacion,cod_cliente,nro_lugar_entrega,fecha_vencimiento,remitos_facturados,Mcampo_control,cae,fecha_vencimiento_cae,tipo_facturacion,numero_ci,saca_v)
VALUES
('FB',7,${number},'${FISCAL_DATE}',${CLIENT},${POINT},'${COVERAGE_END}','${sqlString(remitosFacturados())}',NULL,'${sqlString(cae)}','${sqlString(caeFchVto)}',1,NULL,NULL);
INSERT INTO dbo.VentasItems
(tipo_comprobante,prefijo,numero,orden,cod_item,cantidad,precio,importe,tasa_iva,litros_abonados)
VALUES ('FB',7,${number},1,1,${QUANTITY},${PRICE},${TOTAL},21,NULL);
COMMIT TRANSACTION;
SELECT 'FB' AS tipo_comprobante,7 AS prefijo,${number} AS numero,'${sqlString(cae)}' AS cae,'${sqlString(caeFchVto)}' AS fecha_vencimiento_cae
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`)
}

function upsertLedger({ number, cae, caeFchVto, observaciones }) {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true })
  const header = 'fecha_registro;cliente;punto;periodos;remitos;precio_x20;cantidad_x20;total;tipo;prefijo;numero;cae;vencimiento_cae;estado;observaciones\n'
  const current = fs.existsSync(LEDGER_PATH) ? fs.readFileSync(LEDGER_PATH, 'utf8') : header
  const key = `"${CLIENT}";"${POINT}";"2026-02,2026-03,2026-04,2026-05";`
  const lines = current.split(/\r?\n/).filter(Boolean)
  const withoutCurrent = lines.filter((line, index) => index === 0 || !line.includes(key))
  const next = [
    ...withoutCurrent,
    [new Date().toISOString(), CLIENT, POINT, '2026-02,2026-03,2026-04,2026-05', remitosFacturados(), PRICE, QUANTITY, TOTAL, 'FB', 7, number, cae, caeFchVto, 'AUTORIZADA', JSON.stringify(observaciones || [])].map(csvValue).join(';')
  ]
  fs.writeFileSync(LEDGER_PATH, `${next.join('\n')}\n`)
}

async function main() {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const { header, remitos } = readAndValidate(sql)
  const preflight = new PendingFiscalPreflight({
    sql, representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, ptoVtas: [7], concepto: 1
  })

  if (!EMIT) {
    console.log(JSON.stringify({
      modo: 'PREVIEW', environment: 'produccion', llama_arca: false, escribe_db: false,
      cliente: `${CLIENT}/${POINT}`, remitos, remitos_facturados: remitosFacturados(), cantidad_x20: QUANTITY,
      precio_x20: PRICE, total: TOTAL, fecha_operacion: FISCAL_DATE, fecha_vencimiento: COVERAGE_END,
      idempotency_key: IDEMPOTENCY_KEY, tipo: 'FB/7', categoria: header.categoria
    }, null, 2))
    return
  }

  const expected = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: 7 })
  const provider = new ArcaApiProvider({
    environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857',
    ptoVta: 7, concepto: 1, fechaHomologacion: FISCAL_DATE, legacyPriceMode: 'gross'
  })
  const authorizationPreview = provider.buildAuthorizationPreview(buildInvoiceRecord(header, expected.proximoComprobante))
  if (Math.abs(Number(authorizationPreview.totals.grossTotalDelta || 0)) > 0.05) {
    throw new Error(`El total ARCA no cierra: ${authorizationPreview.totals.grossTotalDelta}.`)
  }
  const response = await postFactura({ payload: authorizationPreview.payload, idempotencyKey: IDEMPOTENCY_KEY })
  const approval = approvalFrom(response)
  if (approval.resultado !== 'A' || approval.cbteNro !== expected.proximoComprobante || approval.ptoVta !== 7 || approval.cbteTipo !== 6 || !approval.cae || !approval.caeFchVto) {
    throw new Error(`ARCA no aprobo la FB/7 esperada ${expected.proximoComprobante}: ${JSON.stringify(response.response)}`)
  }
  const caeFchVto = normalizeCaeDate(approval.caeFchVto)
  const insert = insertAuthorizedInvoice(sql, { number: approval.cbteNro, cae: approval.cae, caeFchVto })
  upsertLedger({ number: approval.cbteNro, cae: approval.cae, caeFchVto, observaciones: approval.observaciones })
  console.log(JSON.stringify({
    resultado: approval.resultado, tipo: 'FB', prefijo: 7, numero: approval.cbteNro, cae: approval.cae,
    vencimiento_cae: caeFchVto, total: TOTAL, remitos_facturados: remitosFacturados(), insert,
    observaciones: approval.observaciones, errores: approval.errores, ledger: LEDGER_PATH, pdf_generado: false
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exitCode = 1
})
