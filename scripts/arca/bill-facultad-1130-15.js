/* Five Faculty invoices for 1130/15. No PDF. */
const fs = require('fs')
const path = require('path')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { postFactura } = require('./arca-api-read-only-client')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const CLIENT = 1130
const POINT = 15
const PRICE = 7500
const FISCAL_DATE = new Date().toISOString().slice(0, 10)
const COVERAGE_END = '2026-05-01'
const LEDGER_PATH = path.resolve(__dirname, '../../records/facultad-billing-ledger.csv')

// Keep whole remitos together while keeping every invoice at or below $320,000.
const INVOICES = [
  { id: '01', remitos: [30370, 30384, 30413, 30894], quantity: 41, periods: '2026-02,2026-05' },
  { id: '02', remitos: [30446, 30496, 30539], quantity: 38, periods: '2026-03' },
  { id: '03', remitos: [30556, 30585, 30620], quantity: 39, periods: '2026-03,2026-04' },
  { id: '04', remitos: [30662, 30690, 30737], quantity: 37, periods: '2026-04' },
  { id: '05', remitos: [30783, 30827, 30859], quantity: 34, periods: '2026-05' }
]

const esc = value => String(value ?? '').replace(/'/g, "''")
const csv = value => `"${String(value ?? '').replace(/"/g, '""')}"`
const remitosFacturados = numbers => `REMITOS: Prefijo: 2 Numeros: ${numbers.join(',')}`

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
  const allNumbers = INVOICES.flatMap(invoice => invoice.remitos)
  const result = sql.queryJson(`
SET NOCOUNT ON;
SELECT (
  SELECT TOP (1) c.razon_social, CAST(c.cuit AS varchar(20)) AS cuit, c.cod_categoria,
    ci.categoria, ci.tipofactura, CAST(c.tipo_fact_ctacte AS int) AS tipo_fact_ctacte
  FROM dbo.Cliente c
  LEFT JOIN dbo.CategoriaIva ci ON ci.cod_categoria=c.cod_categoria
  WHERE c.cod_cliente=${CLIENT}
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES
) AS header,
(
  SELECT CAST(m.numero_remito AS int) AS numero,
    CAST(SUM(CASE WHEN mi.cod_item=1 THEN COALESCE(mi.cantidad,0) ELSE 0 END) AS decimal(18,2)) AS x20,
    CAST(SUM(CASE WHEN mi.cod_item=2 THEN COALESCE(mi.cantidad,0) ELSE 0 END) AS decimal(18,2)) AS x10
  FROM dbo.MovFisicos m
  INNER JOIN dbo.MovFisicosItems mi ON mi.tipo_comprobante=m.tipo_comprobante AND mi.prefijo_remito=m.prefijo_remito AND mi.numero_remito=m.numero_remito
  WHERE m.cod_cliente=${CLIENT} AND m.nro_lugar_entrega=${POINT}
    AND LTRIM(RTRIM(m.tipo_comprobante))='RR' AND m.prefijo_remito=2
    AND m.numero_remito IN (${allNumbers.join(',')})
  GROUP BY m.numero_remito
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS remitos,
(
  SELECT CAST(v.numero AS int) AS numero, CONVERT(varchar(max),v.remitos_facturados) AS remitos_facturados
  FROM dbo.Ventas v
  WHERE v.cod_cliente=${CLIENT} AND v.nro_lugar_entrega=${POINT}
    AND (${allNumbers.map(number => `CONVERT(varchar(max),v.remitos_facturados) LIKE '%${number}%'`).join(' OR ')})
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS facturas_existentes
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`) || {}

  const header = result.header ? JSON.parse(result.header) : null
  const remitos = result.remitos || []
  const existing = result.facturas_existentes || []
  if (!header || String(header.tipofactura || '').trim().toUpperCase() !== 'B') {
    throw new Error('1130/15 no corresponde a FB.')
  }
  if (existing.length) {
    throw new Error(`Hay RR ya facturados: ${existing.map(row => row.remitos_facturados).join(' | ')}`)
  }
  if (remitos.length !== allNumbers.length) {
    throw new Error(`Faltan RR fuente: se encontraron ${remitos.length} de ${allNumbers.length}.`)
  }
  const byNumber = new Map(remitos.map(row => [Number(row.numero), row]))
  for (const invoice of INVOICES) {
    const selected = invoice.remitos.map(number => byNumber.get(number))
    const x20 = selected.reduce((sum, row) => sum + Number(row?.x20 || 0), 0)
    const x10 = selected.reduce((sum, row) => sum + Number(row?.x10 || 0), 0)
    if (x20 !== invoice.quantity || x10 !== 0) {
      throw new Error(`La parte ${invoice.id} no cierra: x20=${x20}, x10=${x10}.`)
    }
  }
  return header
}

function invoiceRecord(header, invoice, number) {
  const total = invoice.quantity * PRICE
  return {
    venta: {
      tipo_comprobante: 'FB', prefijo: 7, numero: number,
      fecha_operacion: `${FISCAL_DATE}T00:00:00`, fecha_vencimiento: `${COVERAGE_END}T00:00:00`,
      cod_cliente: CLIENT, nro_lugar_entrega: POINT, tipo_facturacion: Number(header.tipo_fact_ctacte),
      cae: null, cod_categoria: header.cod_categoria
    },
    cliente: { cod_cliente: CLIENT, razon_social: header.razon_social, cuit: header.cuit, cod_categoria: header.cod_categoria },
    categoriaIva: { cod_categoria: header.cod_categoria, categoria: header.categoria, tipofactura: header.tipofactura },
    items: [{ orden: 1, cod_item: 1, cantidad: invoice.quantity, precio: PRICE, importe: total, tasa_iva: 21, denominacion: 'ALQUILER - FEBRERO A MAYO 2026' }]
  }
}

function save(sql, invoice, approval) {
  const vence = caeDate(approval.vence)
  const total = invoice.quantity * PRICE
  return sql.executeWriteBatch(`
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF EXISTS (SELECT 1 FROM dbo.Ventas WITH (UPDLOCK,HOLDLOCK) WHERE tipo_comprobante='FB' AND prefijo=7 AND numero=${approval.numero}) THROW 55400, 'La FB/7 ya existe.', 1;
IF EXISTS (SELECT 1 FROM dbo.Cobros WITH (UPDLOCK,HOLDLOCK) WHERE tipo_comprobante_cobro='FB' AND prefijo_recibo=7 AND numero_recibo=${approval.numero}) THROW 55401, 'El numero FB/7 esta usado por un Cobro.', 1;
INSERT INTO dbo.Ventas (tipo_comprobante,prefijo,numero,fecha_operacion,cod_cliente,nro_lugar_entrega,fecha_vencimiento,remitos_facturados,Mcampo_control,cae,fecha_vencimiento_cae,tipo_facturacion,numero_ci,saca_v)
VALUES ('FB',7,${approval.numero},'${FISCAL_DATE}',${CLIENT},${POINT},'${COVERAGE_END}','${esc(remitosFacturados(invoice.remitos))}',NULL,'${esc(approval.cae)}','${vence}',1,NULL,NULL);
INSERT INTO dbo.VentasItems (tipo_comprobante,prefijo,numero,orden,cod_item,cantidad,precio,importe,tasa_iva,litros_abonados)
VALUES ('FB',7,${approval.numero},1,1,${invoice.quantity},${PRICE},${total},21,NULL);
COMMIT TRANSACTION;
SELECT 'FB' AS tipo_comprobante,7 AS prefijo,${approval.numero} AS numero,'${esc(approval.cae)}' AS cae,'${vence}' AS fecha_vencimiento_cae FOR JSON PATH, WITHOUT_ARRAY_WRAPPER;
`)
}

function appendLedger(invoice, approval) {
  const total = invoice.quantity * PRICE
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true })
  if (!fs.existsSync(LEDGER_PATH)) fs.writeFileSync(LEDGER_PATH, 'fecha_registro;cliente;punto;periodos;remitos;precio_x20;cantidad_x20;total;tipo;prefijo;numero;cae;vencimiento_cae;estado;observaciones\n')
  fs.appendFileSync(LEDGER_PATH, `${[new Date().toISOString(), CLIENT, POINT, invoice.periods, remitosFacturados(invoice.remitos), PRICE, invoice.quantity, total, 'FB', 7, approval.numero, approval.cae, caeDate(approval.vence), 'AUTORIZADA', JSON.stringify(approval.observaciones)].map(csv).join(';')}\n`)
}

async function main() {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const header = readSource(sql)
  const preflight = new PendingFiscalPreflight({ sql, representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, ptoVtas: [7], concepto: 1 })
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, concepto: 1, fechaHomologacion: FISCAL_DATE, legacyPriceMode: 'gross' })
  const results = []
  for (const invoice of INVOICES) {
    const expected = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: 7 })
    const preview = provider.buildAuthorizationPreview(invoiceRecord(header, invoice, expected.proximoComprobante))
    if (Math.abs(Number(preview.totals.grossTotalDelta || 0)) > 0.05) throw new Error(`El total ARCA no cierra para la parte ${invoice.id}.`)
    const approval = approvalFrom(await postFactura({ payload: preview.payload, idempotencyKey: `PROD-FACULTAD-1130-15-202602-202605-${invoice.id}` }))
    if (approval.resultado !== 'A' || approval.numero !== expected.proximoComprobante || approval.punto !== 7 || approval.tipo !== 6 || !approval.cae || !approval.vence) {
      throw new Error(`ARCA no aprobo la parte ${invoice.id} para FB/7-${expected.proximoComprobante}: ${JSON.stringify({ resultado: approval.resultado, numero: approval.numero, observaciones: approval.observaciones, errores: approval.errores })}`)
    }
    save(sql, invoice, approval)
    appendLedger(invoice, approval)
    results.push({ numero: approval.numero, cae: approval.cae, vencimiento_cae: caeDate(approval.vence), cantidad: invoice.quantity, total: invoice.quantity * PRICE, observaciones: approval.observaciones })
  }
  console.log(JSON.stringify({ cliente: CLIENT, punto: POINT, resultados: results, total: results.reduce((sum, row) => sum + row.total, 0), pdf_generado: false }, null, 2))
}

main().catch(error => { console.error(error instanceof Error ? error.stack || error.message : error); process.exitCode = 1 })
