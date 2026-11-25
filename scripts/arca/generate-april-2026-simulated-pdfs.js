/*
 * Generates internal April 2026 billing simulations from existing RR movements.
 * It is intentionally read-only: no ARCA request and no NAVIERA write occurs.
 * Run with: npx electron scripts/arca/generate-april-2026-simulated-pdfs.js
 */

const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { PythonOdbcSqlServer } = require('./local-sql-server')

const PERIOD_START = '2026-04-01'
const PERIOD_END = '2026-05-01'
const UNIT_PRICE = 7500
const MAX_TOTAL = 320000
const MAX_QUANTITY = Math.floor(MAX_TOTAL / UNIT_PRICE)
const SIMULATED_CAE = '123456789'
const TARGET_CLIENTS = [1130, 2604]
const OUTPUT_DIRECTORY = path.resolve(__dirname, '../../outputs/simulacion-abril-2026')

const escapeHtml = value =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')

const formatMoney = value =>
  new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(value) || 0)

const formatDate = value => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''))
  return match ? `${match[3]}/${match[2]}/${match[1]}` : String(value || '')
}

const formatCuit = value => {
  const raw = String(value || '').trim()
  const digits = raw.replace(/\D/g, '')
  return digits.length === 11 ? `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}` : raw
}

const dataUrl = filePath => `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`

const readAprilSources = sql => {
  const clients = sql.queryJson(`
SELECT
  CAST(c.cod_cliente AS int) AS cod_cliente,
  NULLIF(LTRIM(RTRIM(c.razon_social)), '') AS razon_social,
  NULLIF(LTRIM(RTRIM(c.dom_fiscal1)), '') AS dom_fiscal1,
  NULLIF(LTRIM(RTRIM(c.cuit)), '') AS cuit,
  NULLIF(LTRIM(RTRIM(ci.categoria)), '') AS categoria_iva,
  NULLIF(LTRIM(RTRIM(ci.tipofactura)), '') AS tipofactura
FROM dbo.Cliente AS c
LEFT JOIN dbo.CategoriaIva AS ci ON ci.cod_categoria = c.cod_categoria
WHERE c.cod_cliente IN (${TARGET_CLIENTS.join(',')})
FOR JSON PATH, INCLUDE_NULL_VALUES;
`) || []

  const remitos = sql.queryJson(`
SELECT
  CAST(m.cod_cliente AS int) AS cod_cliente,
  CAST(m.nro_lugar_entrega AS int) AS nro_lugar_entrega,
  CAST(m.prefijo_remito AS int) AS prefijo,
  CAST(m.numero_remito AS int) AS numero,
  CONVERT(varchar(10), m.fecha_remito, 23) AS fecha,
  CAST(SUM(CASE WHEN mi.cod_item = 1 THEN COALESCE(mi.cantidad, 0) ELSE 0 END) AS decimal(18, 2)) AS cantidad
FROM dbo.MovFisicos AS m
INNER JOIN dbo.MovFisicosItems AS mi
  ON mi.tipo_comprobante = m.tipo_comprobante
 AND mi.prefijo_remito = m.prefijo_remito
 AND mi.numero_remito = m.numero_remito
WHERE m.cod_cliente IN (${TARGET_CLIENTS.join(',')})
  AND LTRIM(RTRIM(m.tipo_comprobante)) = 'RR'
  AND CONVERT(date, m.fecha_remito) >= '${PERIOD_START}'
  AND CONVERT(date, m.fecha_remito) < '${PERIOD_END}'
GROUP BY m.cod_cliente, m.nro_lugar_entrega, m.prefijo_remito, m.numero_remito, m.fecha_remito
HAVING SUM(CASE WHEN mi.cod_item = 1 THEN COALESCE(mi.cantidad, 0) ELSE 0 END) > 0
ORDER BY m.cod_cliente, m.nro_lugar_entrega, m.fecha_remito, m.prefijo_remito, m.numero_remito
FOR JSON PATH, INCLUDE_NULL_VALUES;
`) || []

  const byClient = new Map(clients.map(client => [Number(client.cod_cliente), client]))
  const byPoint = new Map()
  for (const row of remitos) {
    const client = byClient.get(Number(row.cod_cliente))
    const quantity = Number(row.cantidad)
    if (!client || !Number.isInteger(quantity) || quantity <= 0) {
      throw new Error(`RR invalido para simulacion: ${JSON.stringify(row)}`)
    }
    const key = `${row.cod_cliente}/${row.nro_lugar_entrega}`
    if (!byPoint.has(key)) {
      byPoint.set(key, {
        client,
        codCliente: Number(row.cod_cliente),
        punto: Number(row.nro_lugar_entrega),
        remitos: []
      })
    }
    byPoint.get(key).remitos.push({
      prefijo: Number(row.prefijo),
      numero: Number(row.numero),
      fecha: String(row.fecha),
      cantidad: quantity
    })
  }

  return [...byPoint.values()]
    .map(group => ({
      ...group,
      cantidad: group.remitos.reduce((sum, remito) => sum + remito.cantidad, 0),
      total: group.remitos.reduce((sum, remito) => sum + remito.cantidad * UNIT_PRICE, 0)
    }))
    .filter(group => group.total > 150000)
    .sort((left, right) => left.codCliente - right.codCliente || left.punto - right.punto)
}

const splitRemitos = group => {
  const remaining = group.remitos.map(remito => ({ ...remito }))
  const documents = []

  while (remaining.some(remito => remito.cantidad > 0)) {
    let available = MAX_QUANTITY
    const allocated = []
    for (const remito of remaining) {
      if (available === 0) break
      if (remito.cantidad <= 0) continue
      const quantity = Math.min(available, remito.cantidad)
      allocated.push({ ...remito, cantidad: quantity })
      remito.cantidad -= quantity
      available -= quantity
    }
    const quantity = allocated.reduce((sum, remito) => sum + remito.cantidad, 0)
    if (quantity <= 0 || quantity * UNIT_PRICE > MAX_TOTAL) {
      throw new Error(`No se pudo dividir ${group.codCliente}/${group.punto} bajo el tope.`)
    }
    documents.push({ quantity, remitos: allocated })
  }

  return documents.map((document, index) => ({
    ...document,
    orden: index + 1,
    totalDocumentos: documents.length
  }))
}

const periodLabel = ({ orden, totalDocumentos }) => {
  if (totalDocumentos === 1) return 'ALQUILER - ABRIL 2026'
  if (totalDocumentos === 2) return `ALQUILER - ${orden === 1 ? '1ER' : '2DA'} QUINCENA ABRIL 2026`
  if (totalDocumentos === 3) {
    const ordinal = ['1ER', '2DO', '3ER'][orden - 1]
    return `ALQUILER - ${ordinal} TERCIO ABRIL 2026`
  }
  return `ALQUILER - PARTE ${orden} DE ${totalDocumentos} - ABRIL 2026`
}

const remitoLabel = remitos => {
  const byPrefix = new Map()
  for (const remito of remitos) {
    const prefix = Number(remito.prefijo)
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, [])
    byPrefix.get(prefix).push(Number(remito.numero))
  }
  return `REMITOS: ${[...byPrefix.entries()]
    .sort(([left], [right]) => left - right)
    .map(([prefix, numbers]) => `Prefijo: ${prefix} Numeros: ${numbers.join(',')}`)
    .join('  //  ')}`
}

const buildHtml = ({ templateUrl, document, sequence }) => {
  const total = document.quantity * UNIT_PRICE
  const simulatedNumber = `0000-${String(sequence).padStart(8, '0')}`
  const itemDescription = periodLabel(document)
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>Simulacion abril 2026</title>
    <style>
      @page { size: A5 landscape; margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; font-family: Arial, Helvetica, sans-serif; }
      * { box-sizing: border-box; }
      .page { position: relative; width: 210mm; height: 148mm; overflow: hidden; background: #fff; }
      .template { position: absolute; inset: 0; width: 210mm; height: 148mm; }
      .erase { position: absolute; background: #fff; }
      .field { position: absolute; font-size: 8.5pt; line-height: 1.15; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bill-number-erase { left: 153.9mm; top: 15.8mm; width: 25.8mm; height: 4.3mm; }
      .date-erase { left: 153.9mm; top: 21.3mm; width: 18.6mm; height: 4.3mm; }
      .client-name-erase { left: 30.6mm; top: 44.2mm; width: 54.6mm; height: 3.8mm; }
      .client-address-erase { left: 30.6mm; top: 48.5mm; width: 22.2mm; height: 3.8mm; }
      .client-iva-erase { left: 156.4mm; top: 44.2mm; width: 12mm; height: 3.8mm; }
      .client-cuit-erase { left: 156.4mm; top: 48.2mm; width: 20mm; height: 3.8mm; }
      .payment-condition-erase { left: 156.4mm; top: 52.35mm; width: 22.5mm; height: 3.8mm; }
      .item-price-erase { left: 150.4mm; top: 65.9mm; width: 15.6mm; height: 4.2mm; }
      .item-total-erase { left: 172.5mm; top: 65.9mm; width: 18.8mm; height: 4.2mm; }
      .total-erase { left: 172.8mm; top: 130.1mm; width: 17mm; height: 4.4mm; }
      .bill-number { left: 154.33mm; top: 16.09mm; width: 25mm; font-size: 10.1pt; }
      .date { left: 154.33mm; top: 21.58mm; width: 18mm; font-size: 10.1pt; }
      .client-name { left: 31mm; top: 44.29mm; width: 54mm; font-size: 7.6pt; }
      .client-address { left: 31mm; top: 48.82mm; width: 100mm; font-size: 7.6pt; }
      .client-iva { left: 156.96mm; top: 44.22mm; width: 13mm; font-size: 7.6pt; }
      .client-cuit { left: 156.96mm; top: 48.19mm; width: 20mm; font-size: 7.6pt; }
      .payment-condition { left: 156.96mm; top: 52.37mm; width: 18mm; font-size: 7.6pt; }
      .item-qty { left: 21.35mm; top: 66.45mm; width: 3.4mm; text-align: right; }
      .item-description { left: 25.41mm; top: 66.45mm; width: 115mm; }
      .item-price { left: 150.95mm; top: 66.45mm; width: 15mm; }
      .item-total { left: 173.05mm; top: 66.45mm; width: 18mm; }
      .remitos { left: 12.67mm; top: 114.15mm; width: 132mm; font-size: 5.85pt; white-space: normal; overflow-wrap: anywhere; }
      .total { left: 173.14mm; top: 130.5mm; width: 17mm; font-size: 9pt; font-weight: 700; }
      .cae-number { left: 52.3mm; top: 140.22mm; width: 50mm; font-size: 8.6pt; font-weight: 700; }
      .cae-date { left: 146.9mm; top: 140.22mm; width: 38mm; font-size: 8.6pt; font-weight: 700; }
      .simulation-bar { position: absolute; z-index: 3; left: 0; top: 0; width: 210mm; padding: 1.6mm 4mm; background: #9f1010; color: #fff; font-size: 8pt; font-weight: 700; text-align: center; letter-spacing: .35mm; }
      .watermark { position: absolute; z-index: 2; left: -12mm; top: 63mm; width: 235mm; color: rgba(180, 0, 0, .34); text-align: center; font-size: 29pt; font-weight: 700; letter-spacing: 1.2mm; transform: rotate(-25deg); pointer-events: none; }
    </style>
  </head>
  <body>
    <section class="page">
      <img class="template" src="${templateUrl}" alt="" />
      <div class="simulation-bar">SIMULACION INTERNA - SIN VALIDEZ FISCAL - NO AUTORIZADA POR ARCA</div>
      <div class="watermark">SIMULACION - SIN VALIDEZ FISCAL</div>
      <div class="erase bill-number-erase"></div><div class="erase date-erase"></div>
      <div class="erase client-name-erase"></div><div class="erase client-address-erase"></div>
      <div class="erase client-iva-erase"></div><div class="erase client-cuit-erase"></div>
      <div class="erase payment-condition-erase"></div><div class="erase item-price-erase"></div>
      <div class="erase item-total-erase"></div><div class="erase total-erase"></div>
      <div class="field bill-number">${simulatedNumber}</div>
      <div class="field date">30/04/2026</div>
      <div class="field client-name">${escapeHtml(document.client.razon_social)}</div>
      <div class="field client-address">${escapeHtml(document.client.dom_fiscal1 || '')}</div>
      <div class="field client-iva">${escapeHtml(document.client.categoria_iva || '')}</div>
      <div class="field client-cuit">${escapeHtml(formatCuit(document.client.cuit))}</div>
      <div class="field payment-condition">Contado</div>
      <div class="field item-qty">${document.quantity}</div>
      <div class="field item-description">${escapeHtml(itemDescription)}</div>
      <div class="field item-price">$ ${formatMoney(UNIT_PRICE)}</div>
      <div class="field item-total">$ ${formatMoney(total)}</div>
      <div class="field remitos">${escapeHtml(remitoLabel(document.remitos))}</div>
      <div class="field total">${formatMoney(total)}</div>
      <div class="field cae-number">SIMULADO ${SIMULATED_CAE}</div>
      <div class="field cae-date">SIN VALIDEZ FISCAL</div>
    </section>
  </body>
</html>`
}

const printPdf = async html => {
  const temporaryPath = path.join(os.tmpdir(), `patnav-april-simulation-${process.pid}-${Date.now()}.html`)
  await fs.promises.writeFile(temporaryPath, html)
  const window = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  })
  try {
    await window.loadFile(temporaryPath)
    return await window.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A5',
      landscape: true,
      preferCSSPageSize: true
    })
  } finally {
    window.destroy()
    await fs.promises.unlink(temporaryPath).catch(() => {})
  }
}

const main = async () => {
  const sql = new PythonOdbcSqlServer({ database: 'NAVIERA' })
  const groups = readAprilSources(sql)
  if (groups.length === 0) throw new Error('No se encontraron ventas de abril por encima de $150.000.')
  if (groups.some(group => String(group.client.tipofactura || '').trim().toUpperCase() !== 'B')) {
    throw new Error('La simulacion requiere CategoriaIva.tipofactura=B para todos los destinatarios.')
  }

  await fs.promises.mkdir(OUTPUT_DIRECTORY, { recursive: true })
  const templateUrl = dataUrl(path.resolve(__dirname, '../../src/assets/facultad/fb-template.png'))
  const documents = groups.flatMap(group =>
    splitRemitos(group).map(part => ({ ...part, ...group, total: part.quantity * UNIT_PRICE }))
  )

  const saved = []
  for (const [index, document] of documents.entries()) {
    const sequence = index + 1
    const html = buildHtml({ templateUrl, document, sequence })
    const buffer = await printPdf(html)
    const fileName = `SIM-ABR-2026-C${document.codCliente}-P${String(document.punto).padStart(2, '0')}-${String(document.orden).padStart(2, '0')}.pdf`
    const filePath = path.join(OUTPUT_DIRECTORY, fileName)
    await fs.promises.writeFile(filePath, buffer)
    saved.push({
      archivo: fileName,
      cliente: document.codCliente,
      punto: document.punto,
      parte: `${document.orden}/${document.totalDocumentos}`,
      periodo: periodLabel(document),
      cantidad: document.quantity,
      precio_unitario: UNIT_PRICE,
      total: document.total,
      remitos: document.remitos,
      cae_simulado: SIMULATED_CAE
    })
  }

  const summary = {
    aviso: 'SIMULACION INTERNA. SIN VALIDEZ FISCAL. No se consulto ARCA ni se escribio NAVIERA.',
    periodo: 'abril 2026',
    condicion_venta: 'Contado',
    precio_unitario: UNIT_PRICE,
    tope_por_comprobante: MAX_TOTAL,
    cae_simulado: SIMULATED_CAE,
    comprobantes: saved,
    cantidad_comprobantes: saved.length,
    total: saved.reduce((sum, row) => sum + row.total, 0)
  }
  await fs.promises.writeFile(path.join(OUTPUT_DIRECTORY, 'resumen.json'), `${JSON.stringify(summary, null, 2)}\n`)
  await fs.promises.writeFile(
    path.join(OUTPUT_DIRECTORY, 'LEEME.txt'),
    [
      'SIMULACION INTERNA - SIN VALIDEZ FISCAL',
      'Periodo: abril 2026',
      'Condicion de venta: Contado',
      `CAE simulado: ${SIMULATED_CAE}`,
      'No se consulto ARCA ni se modifico NAVIERA.',
      `Comprobantes generados: ${saved.length}`,
      `Total simulado: $ ${formatMoney(summary.total)}`
    ].join('\n') + '\n'
  )
  console.log(JSON.stringify({ output: OUTPUT_DIRECTORY, comprobantes: saved.length, total: summary.total }, null, 2))
}

app.commandLine.appendSwitch('disable-gpu')
app.on('window-all-closed', event => event.preventDefault())
app.whenReady()
  .then(main)
  .then(() => app.quit())
  .catch(error => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    app.exitCode = 1
    app.quit()
  })
