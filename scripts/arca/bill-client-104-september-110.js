/* Shared September 2026 billing for client 104. No special ledger or PDF. */
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { LegacyInvoiceRepository } = require('./legacy-invoice-repository')
const { postFactura } = require('./arca-api-read-only-client')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const CLIENT = 104
const BILLING_POINT = 1
const FISCAL_POINT = 7
const PERIOD = '2026-09-01'
const CONTENT_ITEM = 1
const RENTAL_ITEM = 7
const CONTENT_PRICE = 7000
const RENTAL_COUNT = 12
const EXPECTED_QUANTITY = 110
const REMITOS = [
  [1, 32242], [2, 31341], [3, 26010], [2, 31344], [2, 31345], [1, 32256], [1, 32258],
  [3, 26030], [3, 26032], [1, 32282], [1, 32286], [1, 32287], [2, 31419], [3, 26056],
  [1, 32312], [2, 31423], [2, 31424], [1, 32313], [1, 32316], [3, 26074], [1, 32333],
  [2, 31447], [1, 32338], [1, 32356]
]

const arcaDate = () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Argentina/Tucuman', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date())
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${value.year}-${value.month}-${value.day}`
}

const FISCAL_DATE = arcaDate()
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

function readSource(sql) {
  const source = sql.queryJson(`
SET NOCOUNT ON;
SELECT (
  SELECT TOP (1)
    c.razon_social, CAST(c.cuit AS varchar(20)) AS cuit, c.cod_categoria,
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
    AND (${REMITOS.map(([prefix, number]) => `(m.prefijo_remito = ${prefix} AND m.numero_remito = ${number})`).join(' OR ')})
  GROUP BY m.prefijo_remito, m.numero_remito
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS remitos, (
  SELECT CONVERT(varchar(max), v.remitos_facturados) AS remitos_facturados
  FROM dbo.Ventas AS v
  WHERE v.cod_cliente = ${CLIENT}
    AND (${REMITOS.map(([, number]) => `CONVERT(varchar(max), v.remitos_facturados) LIKE '%${number}%'`).join(' OR ')})
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS existentes
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`) || {}

  const header = source.header ? JSON.parse(source.header) : null
  const quantity = (source.remitos || []).reduce((total, remito) => total + Number(remito.x20 || 0), 0)
  if (!header || String(header.tipofactura || '').trim().toUpperCase() !== 'B') {
    throw new Error('El cliente 104 no esta configurado para FB.')
  }
  if ((source.remitos || []).length !== REMITOS.length || quantity !== EXPECTED_QUANTITY) {
    throw new Error(`Los RR seleccionados no suman el corte esperado: ${quantity} x20.`)
  }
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
      tipo_comprobante: 'FB',
      prefijo: FISCAL_POINT,
      numero: number,
      fecha_operacion: `${FISCAL_DATE}T00:00:00`,
      fecha_vencimiento: `${PERIOD}T00:00:00`,
      cod_cliente: CLIENT,
      nro_lugar_entrega: BILLING_POINT,
      remitos_facturados: remitosFacturados(),
      cae: null,
      fecha_vencimiento_cae: null,
      Mcampo_control: null,
      tipo_facturacion: 2,
      numero_ci: null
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
  THROW 55800, 'La FB/7 autorizada ya existe en Ventas.', 1;
IF EXISTS (SELECT 1 FROM dbo.Cobros WITH (UPDLOCK, HOLDLOCK) WHERE LTRIM(RTRIM(tipo_comprobante_cobro)) = 'FB' AND prefijo_recibo = ${FISCAL_POINT} AND numero_recibo = ${approval.numero})
  THROW 55801, 'El numero fiscal autorizado esta usado por un Cobro.', 1;
IF EXISTS (SELECT 1 FROM dbo.Ventas WITH (UPDLOCK, HOLDLOCK) WHERE cod_cliente = ${CLIENT} AND LTRIM(RTRIM(tipo_comprobante)) IN ('FA','FB') AND prefijo = ${FISCAL_POINT} AND CONVERT(date, fecha_vencimiento) = '${PERIOD}')
  THROW 55802, 'Ya existe una factura FB/7 activa para septiembre del cliente 104.', 1;
IF EXISTS (SELECT 1 FROM dbo.Ventas AS v WHERE v.cod_cliente = ${CLIENT} AND (${REMITOS.map(([, number]) => `CONVERT(varchar(max), v.remitos_facturados) LIKE '%${number}%'`).join(' OR ')}))
  THROW 55803, 'Uno o mas RR seleccionados ya estan facturados.', 1;

INSERT INTO dbo.Ventas
  (tipo_comprobante, prefijo, numero, fecha_operacion, cod_cliente, nro_lugar_entrega, fecha_vencimiento, remitos_facturados, Mcampo_control, cae, fecha_vencimiento_cae, tipo_facturacion, numero_ci, saca_v)
VALUES
  ('FB', ${FISCAL_POINT}, ${approval.numero}, '${FISCAL_DATE}', ${CLIENT}, ${BILLING_POINT}, '${PERIOD}', '${escapeSql(remitosFacturados())}', NULL, '${escapeSql(approval.cae)}', '${vencimientoCae}', 2, NULL, NULL);

INSERT INTO dbo.VentasItems
  (tipo_comprobante, prefijo, numero, orden, cod_item, cantidad, precio, importe, tasa_iva, litros_abonados)
VALUES
  ('FB', ${FISCAL_POINT}, ${approval.numero}, 1, ${RENTAL_ITEM}, ${RENTAL_COUNT}, 0, 0, 21, NULL),
  ('FB', ${FISCAL_POINT}, ${approval.numero}, 2, ${CONTENT_ITEM}, ${EXPECTED_QUANTITY}, ${CONTENT_PRICE}, ${TOTAL}, 21, NULL);

UPDATE dbo.Talonario
SET ult_numero = CASE WHEN CAST(ult_numero AS int) < ${approval.numero} THEN ${approval.numero} ELSE ult_numero END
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
  const reference = new LegacyInvoiceRepository(sql).getInvoice({ tipo: 'FB', prefijo: 7, numero: 49076 })
  if (!reference.venta || !reference.cliente || !reference.categoriaIva) {
    throw new Error('No se pudo obtener la FB/7-49076 como patron del cliente 104.')
  }
  const preflight = new PendingFiscalPreflight({
    sql, representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: FISCAL_POINT, ptoVtas: [FISCAL_POINT], concepto: 1
  })
  const expected = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: FISCAL_POINT })
  const provider = new ArcaApiProvider({
    environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: FISCAL_POINT,
    concepto: 1, fechaHomologacion: FISCAL_DATE, legacyPriceMode: 'gross'
  })
  const preview = provider.buildAuthorizationPreview(buildInvoice(reference, header, expected.proximoComprobante))
  if (Math.abs(Number(preview.totals.grossTotalDelta || 0)) > 0.05) throw new Error('El total a informar a ARCA no cierra.')
  const approval = approvalFrom(await postFactura({ payload: preview.payload, idempotencyKey: 'PROD-CC-104-202609-RR110' }))
  if (approval.resultado !== 'A' || approval.numero !== expected.proximoComprobante || approval.punto !== FISCAL_POINT || approval.tipo !== 6 || !approval.cae || !approval.vence) {
    throw new Error(`ARCA no aprobo la FB/7: ${JSON.stringify(approval)}`)
  }
  const saved = save(sql, approval)
  console.log(JSON.stringify({
    resultado: approval.resultado, tipo: 'FB', prefijo: FISCAL_POINT, numero: approval.numero, cae: approval.cae,
    fecha_operacion: FISCAL_DATE, fecha_vencimiento: PERIOD, fecha_vencimiento_cae: normalizeCaeDate(approval.vence),
    alquileres: RENTAL_COUNT, cantidad_x20: EXPECTED_QUANTITY, total: TOTAL, remitos_facturados: remitosFacturados(), saved,
    observaciones: approval.observaciones, errores: approval.errores
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exitCode = 1
})
