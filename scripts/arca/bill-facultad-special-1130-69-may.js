/* Faculty special billing. Defaults preserve the original 1130/69 May 2026 run. No PDF is generated here. */
const fs = require('fs')
const path = require('path')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { postFactura } = require('./arca-api-read-only-client')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const CLIENT = Number(process.env.FACULTAD_CLIENT || 1130)
const POINT = Number(process.env.FACULTAD_POINT || 69)
const PRICE = Number(process.env.FACULTAD_PRICE || 7500)
const PERIOD = process.env.FACULTAD_PERIOD || '2026-05'
const COVERAGE_END = process.env.FACULTAD_COVERAGE_END || '2026-05-01'
const REMITO_PREFIX = Number(process.env.FACULTAD_REMITO_PREFIX || 3)
const REMITOS = String(process.env.FACULTAD_REMITOS || '25691,25715,25742,25756')
  .split(',')
  .map(value => Number(value.trim()))
  .filter(Number.isFinite)
const EXPECTED_QUANTITY = Number(process.env.FACULTAD_EXPECTED_QUANTITY || 17)
const LEDGER_PATH = path.resolve(__dirname, '../../records/facultad-special-billing-ledger.csv')

const arcaDate = () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Argentina/Tucuman',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date())
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]))
  return `${value.year}-${value.month}-${value.day}`
}

const FISCAL_DATE = arcaDate()
const TOTAL = PRICE * EXPECTED_QUANTITY
const remitosFacturados = () => `REMITOS: Prefijo: ${REMITO_PREFIX} Numeros: ${REMITOS.join(',')}`
const escapeSql = value => String(value ?? '').replace(/'/g, "''")
const csv = value => `"${String(value ?? '').replace(/"/g, '""')}"`

const caeDate = value => {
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

function readSource(sql) {
  const source = sql.queryJson(`
SET NOCOUNT ON;
SELECT (
  SELECT TOP (1)
    c.razon_social,
    CAST(c.cuit AS varchar(20)) AS cuit,
    c.cod_categoria,
    ci.categoria,
    ci.tipofactura,
    CAST(c.tipo_fact_ctacte AS int) AS tipo_fact_ctacte
  FROM dbo.Cliente AS c
  LEFT JOIN dbo.CategoriaIva AS ci ON ci.cod_categoria = c.cod_categoria
  WHERE c.cod_cliente = ${CLIENT}
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES
) AS header, (
  SELECT
    CAST(m.numero_remito AS int) AS numero,
    CAST(SUM(CASE WHEN mi.cod_item = 1 THEN COALESCE(mi.cantidad, 0) ELSE 0 END) AS decimal(18, 2)) AS x20,
    CAST(SUM(CASE WHEN mi.cod_item = 2 THEN COALESCE(mi.cantidad, 0) ELSE 0 END) AS decimal(18, 2)) AS x10
  FROM dbo.MovFisicos AS m
  INNER JOIN dbo.MovFisicosItems AS mi
    ON mi.tipo_comprobante = m.tipo_comprobante
   AND mi.prefijo_remito = m.prefijo_remito
   AND mi.numero_remito = m.numero_remito
  WHERE m.cod_cliente = ${CLIENT}
    AND m.nro_lugar_entrega = ${POINT}
    AND LTRIM(RTRIM(m.tipo_comprobante)) = 'RR'
    AND m.prefijo_remito = ${REMITO_PREFIX}
    AND m.numero_remito IN (${REMITOS.join(',')})
  GROUP BY m.numero_remito
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS remitos, (
  SELECT CONVERT(varchar(max), v.remitos_facturados) AS remitos_facturados
  FROM dbo.Ventas AS v
  WHERE v.cod_cliente = ${CLIENT}
    AND v.nro_lugar_entrega = ${POINT}
    AND (${REMITOS.map(number => `CONVERT(varchar(max), v.remitos_facturados) LIKE '%${number}%'`).join(' OR ')})
  FOR JSON PATH, INCLUDE_NULL_VALUES
) AS existentes
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`) || {}

  const header = source.header ? JSON.parse(source.header) : null
  const remitos = source.remitos || []
  const quantity = remitos.reduce((total, remito) => total + Number(remito.x20 || 0), 0)
  const x10 = remitos.reduce((total, remito) => total + Number(remito.x10 || 0), 0)

  if (!header || String(header.tipofactura || '').trim().toUpperCase() !== 'B') {
    throw new Error(`El cliente ${CLIENT} no esta configurado para FB.`)
  }
  if (remitos.length !== REMITOS.length || quantity !== EXPECTED_QUANTITY || x10 !== 0) {
    throw new Error(`Fuente invalida: RR=${remitos.length}, x20=${quantity}, x10=${x10}.`)
  }
  if ((source.existentes || []).length) {
    throw new Error('Uno o mas remitos ya figuran facturados; no se emitio ninguna factura.')
  }
  return header
}

function invoice(header, number) {
  return {
    venta: {
      tipo_comprobante: 'FB',
      prefijo: 7,
      numero: number,
      fecha_operacion: `${FISCAL_DATE}T00:00:00`,
      fecha_vencimiento: `${COVERAGE_END}T00:00:00`,
      cod_cliente: CLIENT,
      nro_lugar_entrega: POINT,
      tipo_facturacion: Number(header.tipo_fact_ctacte),
      cae: null,
      cod_categoria: header.cod_categoria
    },
    cliente: {
      cod_cliente: CLIENT,
      razon_social: header.razon_social,
      cuit: header.cuit,
      cod_categoria: header.cod_categoria
    },
    categoriaIva: {
      cod_categoria: header.cod_categoria,
      categoria: header.categoria,
      tipofactura: header.tipofactura
    },
    items: [
      {
        orden: 1,
        cod_item: 1,
        cantidad: EXPECTED_QUANTITY,
        precio: PRICE,
        importe: TOTAL,
        tasa_iva: 21,
        denominacion: 'CONTENIDO X 20L'
      }
    ]
  }
}

function save(sql, approval) {
  const vencimientoCae = caeDate(approval.vence)
  return sql.executeWriteBatch(`
SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF EXISTS (
  SELECT 1 FROM dbo.Ventas WITH (UPDLOCK, HOLDLOCK)
  WHERE LTRIM(RTRIM(tipo_comprobante)) = 'FB' AND prefijo = 7 AND numero = ${approval.numero}
)
  THROW 55700, 'La FB/7 ya existe en Ventas.', 1;

IF EXISTS (
  SELECT 1 FROM dbo.Cobros WITH (UPDLOCK, HOLDLOCK)
  WHERE LTRIM(RTRIM(tipo_comprobante_cobro)) = 'FB' AND prefijo_recibo = 7 AND numero_recibo = ${approval.numero}
)
  THROW 55701, 'El numero FB/7 esta usado por un Cobro.', 1;

IF EXISTS (
  SELECT 1 FROM dbo.Ventas AS v
  WHERE v.cod_cliente = ${CLIENT}
    AND v.nro_lugar_entrega = ${POINT}
    AND (${REMITOS.map(number => `CONVERT(varchar(max), v.remitos_facturados) LIKE '%${number}%'`).join(' OR ')})
)
  THROW 55702, 'Uno o mas remitos ya figuran facturados.', 1;

INSERT INTO dbo.Ventas
  (tipo_comprobante, prefijo, numero, fecha_operacion, cod_cliente, nro_lugar_entrega,
   fecha_vencimiento, remitos_facturados, Mcampo_control, cae, fecha_vencimiento_cae,
   tipo_facturacion, numero_ci, saca_v)
VALUES
  ('FB', 7, ${approval.numero}, '${FISCAL_DATE}', ${CLIENT}, ${POINT},
   '${COVERAGE_END}', '${escapeSql(remitosFacturados())}', NULL, '${escapeSql(approval.cae)}', '${vencimientoCae}',
   1, NULL, NULL);

INSERT INTO dbo.VentasItems
  (tipo_comprobante, prefijo, numero, orden, cod_item, cantidad, precio, importe, tasa_iva, litros_abonados)
VALUES
  ('FB', 7, ${approval.numero}, 1, 1, ${EXPECTED_QUANTITY}, ${PRICE}, ${TOTAL}, 21, NULL);

UPDATE dbo.Talonario
SET ult_numero = CASE WHEN CAST(ult_numero AS int) < ${approval.numero} THEN ${approval.numero} ELSE ult_numero END
WHERE LTRIM(RTRIM(tipo_comprobante)) = 'FB' AND prefijo = 7;

COMMIT TRANSACTION;
SELECT 'ok' AS status, ${approval.numero} AS numero, '${escapeSql(approval.cae)}' AS cae,
  '${vencimientoCae}' AS fecha_vencimiento_cae, '${COVERAGE_END}' AS fecha_vencimiento
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER;
`)
}

function appendLedger(approval) {
  const header = 'fecha_registro;cliente;punto;periodos;remitos;precio_x20;cantidad_x20;total;tipo;prefijo;numero;cae;vencimiento_cae;estado;observaciones\n'
  if (!fs.existsSync(LEDGER_PATH)) fs.writeFileSync(LEDGER_PATH, header)
  fs.appendFileSync(
    LEDGER_PATH,
    [
      new Date().toISOString(), CLIENT, POINT, PERIOD, remitosFacturados(), PRICE, EXPECTED_QUANTITY, TOTAL,
      'FB', 7, approval.numero, approval.cae, caeDate(approval.vence), 'AUTORIZADA', JSON.stringify(approval.observaciones)
    ].map(csv).join(';') + '\n'
  )
}

async function main() {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })

  const header = readSource(sql)
  const preflight = new PendingFiscalPreflight({
    sql,
    representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857',
    ptoVta: 7,
    ptoVtas: [7],
    concepto: 1
  })
  const expected = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: 7 })
  const provider = new ArcaApiProvider({
    environment: 'produccion',
    representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857',
    ptoVta: 7,
    concepto: 1,
    fechaHomologacion: FISCAL_DATE,
    legacyPriceMode: 'gross'
  })
  const preview = provider.buildAuthorizationPreview(invoice(header, expected.proximoComprobante))
  if (Math.abs(Number(preview.totals.grossTotalDelta || 0)) > 0.05) {
    throw new Error('El total a informar a ARCA no cierra.')
  }

  const approval = approvalFrom(await postFactura({
    payload: preview.payload,
    idempotencyKey: `PROD-FACULTAD-SPECIAL-${CLIENT}-${POINT}-${PERIOD}-RR${REMITOS.length}`
  }))
  if (
    approval.resultado !== 'A' ||
    approval.numero !== expected.proximoComprobante ||
    approval.punto !== 7 ||
    approval.tipo !== 6 ||
    !approval.cae ||
    !approval.vence
  ) {
    throw new Error(`ARCA no aprobo la FB/7: ${JSON.stringify(approval)}`)
  }

  const saved = save(sql, approval)
  appendLedger(approval)
  console.log(JSON.stringify({
    resultado: approval.resultado,
    tipo: 'FB',
    prefijo: 7,
    numero: approval.numero,
    cae: approval.cae,
    fecha_operacion: FISCAL_DATE,
    fecha_vencimiento: COVERAGE_END,
    fecha_vencimiento_cae: caeDate(approval.vence),
    remitos_facturados: remitosFacturados(),
    cantidad_x20: EXPECTED_QUANTITY,
    total: TOTAL,
    saved,
    observaciones: approval.observaciones,
    errores: approval.errores,
    pdf_generado: false
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exitCode = 1
})
