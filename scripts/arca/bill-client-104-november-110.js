/* Client 104, November 2026: 110 units explicitly requested by the operator.
 * Three additional RR references are invoice text only; no stock movements are created.
 * Default is preview. --emit authorizes and persists the invoice with a recovery journal.
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { LegacyInvoiceRepository } = require('./legacy-invoice-repository')
const { postFactura } = require('./arca-api-read-only-client')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const CLIENT = 104
const BILLING_POINT = 1
const FISCAL_POINT = 7
const PERIOD = '2026-11-01'
const CONTENT_ITEM = 1
const RENTAL_ITEM = 7
const CONTENT_PRICE = 7000
const RENTAL_COUNT = 12
const EXPECTED_QUANTITY = 110
const REGISTERED_REMITOS = [
  [1, 32501], [1, 32513], [1, 32515], [1, 32530], [1, 32548],
  [1, 32559], [1, 32566], [1, 32567], [1, 32584], [1, 32585], [1, 32587],
  [2, 31648], [2, 31717], [2, 31721], [2, 31753],
  [3, 26211], [3, 26213], [3, 26229], [3, 26249], [3, 26252], [3, 26269], [3, 26290]
]
const ADDITIONAL_REMITOS = [[1, 32600], [2, 31785], [3, 26293]]
const REMITOS = [...REGISTERED_REMITOS, ...ADDITIONAL_REMITOS]
const EXPECTED_REGISTERED_QUANTITY = 93
const FISCAL_DATE = '2026-12-02'
const JOURNAL_PATH = path.join(__dirname, '../../records/bill-client-104-november-110-2026-12-02.json')
const IDEMPOTENCY_KEY = 'PROD-CC-104-202611-RR110'

const TOTAL = EXPECTED_QUANTITY * CONTENT_PRICE
const escapeSql = value => String(value ?? '').replace(/'/g, "''")

const normalizeCaeDate = value => {
  const raw = String(value || '').trim()
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  throw new Error('ARCA no devolvio un vencimiento de CAE valido.')
}

const approvalFrom = response => {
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

function remitosFacturados() {
  const byPrefix = new Map()
  REMITOS.forEach(([prefix, number]) => byPrefix.set(prefix, [...(byPrefix.get(prefix) || []), number]))
  return `REMITOS: ${[...byPrefix.entries()]
    .sort(([left], [right]) => left - right)
    .map(([prefix, numbers]) => `Prefijo: ${prefix} Numeros: ${numbers.join(',')}`)
    .join('  //  ')}`
}

// Legacy invoices reuse numbers across RR prefixes; compare each prefix's own segment.
function billedRemitoCondition(alias) {
  const field = `COALESCE(CONVERT(varchar(max), ${alias}.remitos_facturados), '')`
  return [1, 2, 3].map(prefix => {
    const start = `CHARINDEX('Prefijo: ${prefix} ', ${field})`
    const segment = `(' ' + SUBSTRING(${field}, ${start}, CHARINDEX('//', ${field} + '//', ${start}) - ${start}) + ' ')`
    const numbers = REMITOS.filter(([p]) => p === prefix).map(([, number]) => `${segment} LIKE '%[^0-9]${number}[^0-9]%'`).join(' OR ')
    return `(${start} > 0 AND (${numbers}))`
  }).join(' OR ')
}

function readSource(sql) {
  const source = sql.queryJson(`
SET NOCOUNT ON;
SELECT (
  SELECT TOP (1)
    c.razon_social, CAST(c.cuit AS varchar(20)) AS cuit, c.cod_categoria,
    (SELECT p.precio FROM dbo.Precio p WHERE p.Cod_lista = c.Cod_lista AND p.cod_item = 1) AS precio_x20,
    ci.categoria, ci.tipofactura, CAST(c.tipo_fact_ctacte AS int) AS tipo_fact_ctacte
  FROM dbo.Cliente AS c
  LEFT JOIN dbo.CategoriaIva AS ci ON ci.cod_categoria = c.cod_categoria
  WHERE c.cod_cliente = ${CLIENT}
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES
) AS header, (
  SELECT
    CAST(m.prefijo_remito AS int) AS prefijo,
    CAST(m.numero_remito AS int) AS numero,
    CAST(SUM(CASE WHEN mi.cod_item = ${CONTENT_ITEM} THEN COALESCE(mi.cantidad, 0) ELSE 0 END) AS decimal(18,2)) AS x20
  FROM dbo.MovFisicos AS m
  INNER JOIN dbo.MovFisicosItems AS mi
    ON mi.tipo_comprobante = m.tipo_comprobante
   AND mi.prefijo_remito = m.prefijo_remito
   AND mi.numero_remito = m.numero_remito
  WHERE m.cod_cliente = ${CLIENT}
    AND LTRIM(RTRIM(m.tipo_comprobante)) = 'RR'
    AND m.fecha_remito >= '${PERIOD}' AND m.fecha_remito < '2026-12-01'
  GROUP BY m.prefijo_remito, m.numero_remito
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS remitos, (
  SELECT CONVERT(varchar(max), v.remitos_facturados) AS remitos_facturados
  FROM dbo.Ventas AS v
  WHERE v.cod_cliente = ${CLIENT}
    AND (${billedRemitoCondition('v')})
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS existentes, (
  SELECT tipo_comprobante,prefijo,numero
  FROM dbo.Ventas
  WHERE cod_cliente = ${CLIENT} AND LTRIM(RTRIM(tipo_comprobante)) IN ('FA','FB','FC')
    AND CONVERT(date, fecha_vencimiento) = '${PERIOD}'
    AND COALESCE(LTRIM(RTRIM(Mcampo_control)), '') <> 'N'
  FOR JSON PATH
) AS facturas_periodo, (
  SELECT prefijo_remito,numero_remito,cod_cliente
  FROM dbo.MovFisicos WHERE LTRIM(RTRIM(tipo_comprobante)) = 'RR'
    AND (${ADDITIONAL_REMITOS.map(([prefix, number]) => `(prefijo_remito = ${prefix} AND numero_remito = ${number})`).join(' OR ')})
  FOR JSON PATH
) AS adicionales_registrados
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`) || {}

  const header = source.header ? JSON.parse(source.header) : null
  const quantity = (source.remitos || []).reduce((total, remito) => total + Number(remito.x20 || 0), 0)
  if (!header || String(header.tipofactura || '').trim().toUpperCase() !== 'B') {
    throw new Error('El cliente 104 no esta configurado para FB.')
  }
  assert.equal(Number(header.precio_x20), CONTENT_PRICE, 'Cambio el precio vigente del cliente.')
  assert.equal(Number(header.tipo_fact_ctacte), 1, 'Cambio la facturacion compartida del cliente.')
  assert.equal(quantity, EXPECTED_REGISTERED_QUANTITY, 'Cambio el consumo registrado de noviembre.')
  const key = ([prefix, number]) => `${prefix}/${number}`
  assert.deepEqual((source.remitos || []).map(r => key([r.prefijo, r.numero])).sort(), REGISTERED_REMITOS.map(key).sort(), 'Cambiaron los RR registrados de noviembre.')
  assert.equal((source.facturas_periodo || []).length, 0, 'Noviembre ya tiene una factura activa.')
  assert.equal((source.adicionales_registrados || []).length, 0, 'Un RR adicional ahora existe en movimientos; revisar antes de emitir.')
  if ((source.existentes || []).length) {
    throw new Error('Uno o mas RR seleccionados ya estan facturados.')
  }
  return header
}

function buildInvoice(referenceInvoice, header, number) {
  return {
    ...referenceInvoice,
    venta: {
      ...referenceInvoice.venta,
      tipo_comprobante: 'FB', prefijo: FISCAL_POINT, numero: number,
      fecha_operacion: `${FISCAL_DATE}T00:00:00`, fecha_vencimiento: `${PERIOD}T00:00:00`,
      cod_cliente: CLIENT, nro_lugar_entrega: BILLING_POINT, remitos_facturados: remitosFacturados(),
      cae: null, fecha_vencimiento_cae: null, Mcampo_control: null, tipo_facturacion: 2, numero_ci: null
    },
    cliente: { ...referenceInvoice.cliente, razon_social: header.razon_social, cuit: header.cuit, cod_categoria: header.cod_categoria },
    categoriaIva: { ...referenceInvoice.categoriaIva, cod_categoria: header.cod_categoria, categoria: header.categoria, tipofactura: header.tipofactura },
    items: [
      { orden: 1, cod_item: RENTAL_ITEM, denominacion: 'ALQUILER $0', cantidad: RENTAL_COUNT, precio: 0, importe: 0, tasa_iva: 21, litros_abonados: null },
      { orden: 2, cod_item: CONTENT_ITEM, denominacion: 'CONTENIDO X 20L', cantidad: EXPECTED_QUANTITY, precio: CONTENT_PRICE, importe: TOTAL, tasa_iva: 21, litros_abonados: null }
    ]
  }
}

function save(sql, approval) {
  const vencimientoCae = normalizeCaeDate(approval.vence)
  return sql.executeWriteBatch(`
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF EXISTS (SELECT 1 FROM dbo.Ventas WITH (UPDLOCK, HOLDLOCK) WHERE LTRIM(RTRIM(tipo_comprobante)) = 'FB' AND prefijo = ${FISCAL_POINT} AND numero = ${approval.numero})
  THROW 55810, 'La FB/7 autorizada ya existe en Ventas.', 1;
IF EXISTS (SELECT 1 FROM dbo.Cobros WITH (UPDLOCK, HOLDLOCK) WHERE LTRIM(RTRIM(tipo_comprobante_cobro)) = 'FB' AND prefijo_recibo = ${FISCAL_POINT} AND numero_recibo = ${approval.numero})
  THROW 55811, 'El numero fiscal autorizado esta usado por un Cobro.', 1;
IF EXISTS (SELECT 1 FROM dbo.Ventas WITH (UPDLOCK, HOLDLOCK) WHERE cod_cliente = ${CLIENT} AND LTRIM(RTRIM(tipo_comprobante)) IN ('FA','FB','FC') AND CONVERT(date, fecha_vencimiento) = '${PERIOD}' AND COALESCE(LTRIM(RTRIM(Mcampo_control)), '') <> 'N')
  THROW 55812, 'Ya existe una factura FB/7 activa para noviembre del cliente 104.', 1;
IF EXISTS (SELECT 1 FROM dbo.Ventas AS v WHERE v.cod_cliente = ${CLIENT} AND (${billedRemitoCondition('v')}))
  THROW 55813, 'Uno o mas RR seleccionados ya estan facturados.', 1;
INSERT INTO dbo.Ventas
  (tipo_comprobante,prefijo,numero,fecha_operacion,cod_cliente,nro_lugar_entrega,fecha_vencimiento,remitos_facturados,Mcampo_control,cae,fecha_vencimiento_cae,tipo_facturacion,numero_ci,saca_v)
VALUES
  ('FB',${FISCAL_POINT},${approval.numero},'${FISCAL_DATE}',${CLIENT},${BILLING_POINT},'${PERIOD}','${escapeSql(remitosFacturados())}',NULL,'${escapeSql(approval.cae)}','${vencimientoCae}',2,NULL,NULL);
INSERT INTO dbo.VentasItems
  (tipo_comprobante,prefijo,numero,orden,cod_item,cantidad,precio,importe,tasa_iva,litros_abonados)
VALUES
  ('FB',${FISCAL_POINT},${approval.numero},1,${RENTAL_ITEM},${RENTAL_COUNT},0,0,21,NULL),
  ('FB',${FISCAL_POINT},${approval.numero},2,${CONTENT_ITEM},${EXPECTED_QUANTITY},${CONTENT_PRICE},${TOTAL},21,NULL);
UPDATE dbo.Talonario SET ult_numero = CASE WHEN CAST(ult_numero AS int) < ${approval.numero} THEN ${approval.numero} ELSE ult_numero END
WHERE LTRIM(RTRIM(tipo_comprobante)) = 'FB' AND prefijo = ${FISCAL_POINT};
COMMIT TRANSACTION;
SELECT 'ok' AS status, ${approval.numero} AS numero, '${escapeSql(approval.cae)}' AS cae, '${vencimientoCae}' AS fecha_vencimiento_cae
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER;
`)
}

async function main() {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const header = readSource(sql)
  const reference = new LegacyInvoiceRepository(sql).getInvoice({ tipo: 'FB', prefijo: 7, numero: 49231 })
  if (!reference.venta || !reference.cliente || !reference.categoriaIva) throw new Error('No se pudo obtener la FB/7-49231 como patron.')
  const preflight = new PendingFiscalPreflight({ sql, representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: FISCAL_POINT, ptoVtas: [FISCAL_POINT], concepto: 1 })
  const expected = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: FISCAL_POINT })
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: FISCAL_POINT, concepto: 1, fechaHomologacion: FISCAL_DATE, legacyPriceMode: 'gross', includeEmail: false })
  const preview = provider.buildAuthorizationPreview(buildInvoice(reference, header, expected.proximoComprobante))
  if (Math.abs(Number(preview.totals.grossTotalDelta || 0)) > 0.05) throw new Error('El total a informar a ARCA no cierra.')
  assert.equal(Number(preview.totals.legacyGrossTotal), TOTAL)
  assert.equal(Number(preview.totals.arcaEstimatedGrossTotal), TOTAL)
  assert.equal(preview.payload.docNro, '30675428081')
  assert.equal(preview.payload.cbteTipo, 6)
  assert.equal(preview.payload.ptoVta, FISCAL_POINT)
  assert.equal(preview.payload.cbteFch, '20261202')
  assert.equal(preview.warnings.length, 0, JSON.stringify(preview.warnings))
  assert.equal(new Set(REMITOS.map(r => r.join('/'))).size, 25)
  assert.equal(preview.payload.email, undefined)
  const plan = {
    cliente: CLIENT, punto: BILLING_POINT, tipo: 'FB', prefijo: FISCAL_POINT,
    numero_esperado: expected.proximoComprobante, fecha: FISCAL_DATE, periodo: PERIOD,
    cantidad_x20: EXPECTED_QUANTITY, precio_x20: CONTENT_PRICE, total: TOTAL,
    cantidad_registrada: EXPECTED_REGISTERED_QUANTITY, alquileres_sin_cargo: RENTAL_COUNT,
    remitos_facturados: remitosFacturados(), remitos_adicionales_solo_texto: ADDITIONAL_REMITOS,
    idempotencyKey: IDEMPOTENCY_KEY, payload: preview.payload, totals: preview.totals
  }
  if (!process.argv.includes('--emit')) {
    console.log(JSON.stringify({ mode: 'preview', ...plan }, null, 2))
    return
  }
  if (fs.existsSync(JOURNAL_PATH)) throw new Error('Ya existe el registro de emision; revisar y recuperar sin volver a emitir.')
  const writeJournal = value => {
    const fd = fs.openSync(JOURNAL_PATH, 'w', 0o600)
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  }
  fs.writeFileSync(JOURNAL_PATH, JSON.stringify({ status: 'prepared', plan }, null, 2), { flag: 'wx', mode: 0o600 })
  const response = await postFactura({ payload: preview.payload, idempotencyKey: IDEMPOTENCY_KEY })
  const approval = approvalFrom(response)
  // Persist the fiscal response before any database write so an authorized CAE can be recovered.
  writeJournal({ status: 'arca-response', plan, response, approval })
  if (!response.ok || approval.resultado !== 'A' || approval.numero !== expected.proximoComprobante || approval.punto !== FISCAL_POINT || approval.tipo !== 6 || !approval.cae || !approval.vence) {
    throw new Error(`ARCA no aprobo la FB/7: ${JSON.stringify(approval)}`)
  }
  const saved = save(sql, approval)
  writeJournal({ status: 'saved', plan, response, approval, saved })
  const actual = new LegacyInvoiceRepository(sql).getInvoice({ tipo: 'FB', prefijo: FISCAL_POINT, numero: approval.numero })
  assert.equal(actual.venta.cod_cliente, CLIENT)
  assert.equal(actual.venta.nro_lugar_entrega, BILLING_POINT)
  assert.equal(actual.venta.cae, String(approval.cae))
  assert.equal(actual.venta.remitos_facturados, remitosFacturados())
  assert.equal(actual.venta.fecha_operacion.slice(0, 10), FISCAL_DATE)
  assert.equal(actual.venta.fecha_vencimiento.slice(0, 10), PERIOD)
  assert.equal(actual.items.length, 2)
  const content = actual.items.find(item => Number(item.cod_item) === CONTENT_ITEM)
  assert.equal(Number(content.cantidad), EXPECTED_QUANTITY)
  assert.equal(Number(content.precio), CONTENT_PRICE)
  assert.equal(Number(content.importe), TOTAL)
  assert.equal(actual.items.reduce((total, item) => total + Number(item.importe), 0), TOTAL)
  writeJournal({ status: 'verified', plan, response, approval, saved })
  console.log(JSON.stringify({ resultado: approval.resultado, tipo: 'FB', prefijo: FISCAL_POINT, numero: approval.numero, cae: approval.cae, fecha_operacion: FISCAL_DATE, periodo: PERIOD, fecha_vencimiento_cae: normalizeCaeDate(approval.vence), cantidad_x20: EXPECTED_QUANTITY, precio_x20: CONTENT_PRICE, total: TOTAL, remitos_facturados: remitosFacturados(), verified: true }, null, 2))
}

main().catch(error => { console.error(error instanceof Error ? error.stack || error.message : error); process.exitCode = 1 })
