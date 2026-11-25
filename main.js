const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron')
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const https = require('https')
const path = require('path')
const { pathToFileURL } = require('url')
const { LocalSqlServer, PythonOdbcSqlServer } = require('./scripts/arca/local-sql-server')
const { AbonoRepository } = require('./scripts/arca/abono-repository')
const { ArcaApiProvider } = require('./scripts/arca/arca-api-provider')
const { AbonoAuthorizationService } = require('./scripts/arca/abono-authorization-service')
const { CuentaCorrienteRepository, CuentaCorrienteAuthorizationService } = require('./scripts/arca/cc-billing-service')
const { FacultadBillingService } = require('./scripts/arca/facultad-billing-service')
const { FacultadPdfService } = require('./scripts/arca/facultad-pdf-service')
const { MovimientosRepository, MovimientosService } = require('./scripts/arca/movimientos-repository')
const { runMovementDeletion } = require('./scripts/arca/run-movement-deletion')
const { DispensersRepository, DispensersService } = require('./scripts/arca/dispensers-repository')
const { ClientOnboardingRepository } = require('./scripts/arca/client-onboarding-repository')
const { FiscalBacklogAuthorizationService } = require('./scripts/arca/fiscal-backlog-authorization-service')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./scripts/arca/arca-runtime-config')
const { sendInvoiceEmail, getInvoiceEmailStatus, getInvoicePdfUrl } = require('./scripts/arca/arca-api-read-only-client')
const { listEmailEvents, updateEmailEvent } = require('./scripts/arca/email-invoice-log')

const getResourcesRoot = () => (app.isPackaged ? process.resourcesPath : path.resolve(__dirname))
const resolveResourcePath = (...segments) => path.join(getResourcesRoot(), ...segments)
const resolveBundledResourcePath = (...segments) => {
  const candidates = [
    path.join(app.getAppPath(), ...segments),
    path.join(__dirname, ...segments),
    resolveResourcePath(...segments)
  ]
  return candidates.find(candidate => fs.existsSync(candidate)) ?? candidates[0]
}

const isDev = process.env.NODE_ENV === 'development'
const DEV_URL = 'http://localhost:5173'
const PROD_URL = `file://${path.join(__dirname, 'dist/index.html')}`
const DEFAULT_URL = isDev ? DEV_URL : PROD_URL
const UPLOADS_DIR = resolveResourcePath('uploads')
const UPLOAD_IMAGE_MIME_TYPES = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp'
})

const ABONOS_PRODUCTION_CONFIRMATION = 'CONFIRMAR_ABONOS_PRODUCCION'
const CC_PRODUCTION_CONFIRMATION = 'CONFIRMAR_CUENTAS_CORRIENTES_PRODUCCION'

const loadLocalEnvFile = () => {
  const envPath = path.join(__dirname, '.env')
  if (!fs.existsSync(envPath)) {
    return
  }

  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || !line.includes('=')) {
      continue
    }
    const [rawKey, ...valueParts] = line.split('=')
    const key = rawKey.trim()
    const value = valueParts.join('=').trim().replace(/^['"]|['"]$/g, '')
    if (key && process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

loadLocalEnvFile()

if (app.isPackaged && process.platform === 'win32') {
  process.env.PATNAV_SQL_BRIDGE_EXECUTABLE = path.join(process.resourcesPath, 'script.exe')
}

// Billing-email history is intentionally local to this installed app. It is
// not stored in NAVIERA and therefore never changes customer accounting data.
if (!process.env.PATNAV_EMAIL_LOG_PATH) {
  process.env.PATNAV_EMAIL_LOG_PATH = path.join(app.getPath('userData'), 'invoice-email-log.json')
}

if (process.platform === 'linux' && process.env.PATNAV_ENABLE_GPU !== '1') {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const getUserFacingError = (error, fallback) => {
  const raw = error instanceof Error ? error.message : String(error || '')
  const sqlServerMatch = raw.match(/\[SQL Server\]([^\r\n]+?)(?:\s+\(\d+\)|\s+\(SQLExecDirectW\)|$)/)
  if (sqlServerMatch?.[1]) {
    return sqlServerMatch[1].trim()
  }
  const pyodbcMatch = raw.match(/pyodbc\.[^\n]+:\s*(.+)$/m)
  if (pyodbcMatch?.[1]) {
    return pyodbcMatch[1].trim()
  }
  const firstMeaningfulLine = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line && !line.startsWith('File "') && !line.startsWith('Traceback'))
  return firstMeaningfulLine || fallback
}

const ensureUploadsDir = () => {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true })
  }
}

const getUploadImageMimeType = fileName =>
  UPLOAD_IMAGE_MIME_TYPES[path.extname(fileName).toLowerCase()] ?? null

const RECORRIDO_DAY_ORDER = Object.freeze({ L: 0, M: 1, X: 2, J: 3, V: 4, S: 5 })

const escapeHtml = value =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')

const normalizeDiaRecorrido = value => String(value ?? '').trim().toUpperCase()

const parseRecorrido = value => {
  const raw = String(value ?? '').trim().toUpperCase()
  const match = /^(\d+)\s*([A-Z])$/.exec(raw)
  if (!match) {
    return { key: raw, numero: Number.POSITIVE_INFINITY, dia: raw.slice(-1) }
  }

  return { key: `${match[1]}${match[2]}`, numero: Number(match[1]), dia: match[2] }
}

const chunkArray = (items, size) => {
  if (!Array.isArray(items) || size <= 0) {
    return []
  }

  const chunks = []
  for (let idx = 0; idx < items.length; idx += size) {
    chunks.push(items.slice(idx, idx + size))
  }
  return chunks
}

const pickRowValue = (row, key) => {
  if (!row || typeof row !== 'object') {
    return undefined
  }
  return row[key] ?? row[key?.toUpperCase?.()] ?? row[key?.toLowerCase?.()]
}

const sanitizePdfBaseName = value => {
  const raw = String(value ?? '').replace(/\.pdf$/i, '').trim() || 'documento'
  const sanitized = raw
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
  return sanitized.slice(0, 80) || 'documento'
}

const normalizeHojaDeRutaRow = row => ({
  motivo: pickRowValue(row, 'Motivo') ?? '',
  detalle: pickRowValue(row, 'DetallesRecorrido') ?? '',
  recorrido: pickRowValue(row, 'Recorrido') ?? '',
  fecha: pickRowValue(row, 'FechasRecorrido') ?? ''
})

const buildHojaDeRutaSlots = rows => {
  const grouped = new Map()

  for (const row of rows ?? []) {
    const normalized = normalizeHojaDeRutaRow(row)
    const parsed = parseRecorrido(normalized.recorrido)
    if (!parsed.key) {
      continue
    }

    const hasContent = [normalized.motivo, normalized.detalle, normalized.fecha].some(
      value => String(value ?? '').trim().length > 0
    )
    if (!hasContent) {
      continue
    }

    const existing = grouped.get(parsed.key) ?? []
    existing.push({ ...normalized, recorrido: parsed.key })
    grouped.set(parsed.key, existing)
  }

  const sortedKeys = [...grouped.keys()].sort((left, right) => {
    const a = parseRecorrido(left)
    const b = parseRecorrido(right)
    if (a.numero !== b.numero) {
      return a.numero - b.numero
    }
    const dayDiff = (RECORRIDO_DAY_ORDER[a.dia] ?? 99) - (RECORRIDO_DAY_ORDER[b.dia] ?? 99)
    if (dayDiff !== 0) {
      return dayDiff
    }
    return left.localeCompare(right)
  })

  const slots = []
  for (const key of sortedKeys) {
    const groupRows = grouped.get(key) ?? []
    const chunks = chunkArray(groupRows, 15)
    chunks.forEach((chunk, index) => {
      const totalParts = chunks.length
      const suffix = totalParts > 1 ? ` (${index + 1}/${totalParts})` : ''
      slots.push({
        recorrido: key,
        title: `${key}${suffix}`,
        rows: chunk
      })
    })
  }

  return slots
}

const paginateHojaDeRutaSlots = slots => {
  const remaining = Array.isArray(slots) ? [...slots] : []
  const pages = []

  while (remaining.length > 0) {
    const remainingCount = remaining.length
    const shouldUseFour =
      remainingCount === 4 || (remainingCount % 3 === 1 && remainingCount > 4)
    const layout = shouldUseFour ? 4 : 3
    const take = shouldUseFour ? 4 : 3
    pages.push({ layout, slots: remaining.splice(0, take) })
  }

  if (pages.length === 0) {
    pages.push({ layout: 3, slots: [] })
  }

  return pages
}

const buildHojaDeRutaHtml = ({ pages }) => {
  const renderSlot = slot => {
    const title = escapeHtml(slot?.title ?? '')
    const rows = Array.isArray(slot?.rows)
      ? slot.rows.filter(row =>
          [row?.motivo, row?.detalle, row?.fecha].some(
            value => String(value ?? '').trim().length > 0
          )
        )
      : []

    const rowMarkup = rows
      .map(
        row => `
          <tr>
            <td class="cell cell--motivo">${escapeHtml(row.motivo ?? '')}</td>
            <td class="cell cell--detalle">${escapeHtml(row.detalle ?? '')}</td>
            <td class="cell cell--fecha">${escapeHtml(row.fecha ?? '')}</td>
          </tr>
        `
      )
      .join('')

    return `
      <section class="slot">
        <header class="slot__header">
          <div class="slot__title">ZONA ${title}</div>
        </header>
        <table class="slot__table" aria-label="Hoja de ruta ${title}">
          <colgroup>
            <col class="col-motivo" />
            <col class="col-detalle" />
            <col class="col-fecha" />
          </colgroup>
          <thead>
            <tr>
              <th>Motivo</th>
              <th>Detalles</th>
              <th>Fecha</th>
            </tr>
          </thead>
          <tbody>
            ${rowMarkup}
          </tbody>
        </table>
      </section>
    `
  }

  const renderPage = (page, index) => {
    const layout = page.layout === 4 ? 4 : 3
    const slots = Array.isArray(page.slots) ? page.slots : []

    const slotMarkup = slots.map(slot => renderSlot(slot)).join('')

    return `
      <section class="page page--${layout}">
        <div class="page__grid page__grid--${layout}">
          ${
            slotMarkup
              ? slotMarkup
              : '<div class="page__empty">Sin registros para este día.</div>'
          }
        </div>
      </section>
    `
  }

  const pageMarkup = pages.map((page, index) => renderPage(page, index)).join('')

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Hoja de Ruta</title>
    <style>
      :root {
        --page-width: 210mm;
        --page-height: 297mm;
        --page-margin: 10mm;
        --content-width: calc(var(--page-width) - (var(--page-margin) * 2));
        --content-height: calc(var(--page-height) - (var(--page-margin) * 2));
      }

      @page { size: A4; margin: var(--page-margin); }
      html, body { margin: 0; padding: 0; background: #fff; color: #111; font-family: Arial, Helvetica, sans-serif; }
      * { box-sizing: border-box; }

      body { width: var(--content-width); }

      .page {
        break-after: page;
        width: var(--content-width);
        min-height: var(--content-height);
      }
      .page:last-child { break-after: auto; }

      .page__grid {
        display: grid;
        gap: 3mm;
        min-height: 0;
        height: 100%;
        width: 100%;
      }
      .page__grid--3 { grid-template-rows: repeat(3, minmax(0, 1fr)); }
      .page__grid--4 { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: repeat(2, minmax(0, 1fr)); }

      .page__empty {
        font-size: 12pt;
        color: #444;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1px dashed #666;
        border-radius: 2mm;
        padding: 6mm;
      }

      .slot {
        border: none;
        border-radius: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 1.5mm;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
      }
      .slot__header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
        min-width: 0;
      }
      .slot__title {
        font-size: 10pt;
        font-weight: 700;
        white-space: nowrap;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .slot__table {
        width: 100%;
        max-width: 100%;
        min-width: 0;
        border-collapse: collapse;
        table-layout: fixed;
        font-size: 8pt;
      }
      .slot__table th, .slot__table td {
        border: 1px solid #111;
        padding: 0.8mm 1.2mm;
        vertical-align: middle;
      }
      .slot__table th {
        background: #f5f5f5;
        font-weight: 700;
        text-align: left;
      }
      .slot__table th, .slot__table td { max-width: 0; }
      .slot__table thead tr { height: 4.8mm; }
      .slot__table tbody tr { height: 4.8mm; }

      .cell {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cell--detalle {
        white-space: normal;
        overflow-wrap: anywhere;
        word-break: break-word;
        text-overflow: clip;
      }

      .col-motivo { width: 22%; }
      .col-detalle { width: 58%; }
      .col-fecha { width: 20%; }

      .page--4 .slot__table { font-size: 7.6pt; }
      .page--4 .slot__title { font-size: 9.4pt; }
      .page--4 .col-motivo { width: 26%; }
      .page--4 .col-detalle { width: 54%; }
      .page--4 .col-fecha { width: 20%; }
    </style>
  </head>
  <body>
    ${pageMarkup}
  </body>
</html>`
}

const FACULTAD_TIPO_COMPROBANTE = 'FB'
const FACULTAD_PREFIJO = 7

const formatFacultadDate = value => {
  const raw = String(value ?? '').trim()
  if (!raw) {
    return ''
  }

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`
  }

  const date = new Date(raw)
  if (!Number.isNaN(date.getTime())) {
    const day = String(date.getDate()).padStart(2, '0')
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const year = String(date.getFullYear())
    return `${day}/${month}/${year}`
  }

  return raw
}

const formatFacultadNumber = value => {
  const number = Number(value)
  if (!Number.isFinite(number)) {
    return String(value ?? '')
  }
  return new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: Number.isInteger(number) ? 0 : 2,
    maximumFractionDigits: 2
  }).format(number)
}

const formatFacultadMoney = value => {
  const number = Number(value)
  if (!Number.isFinite(number)) {
    return ''
  }
  return `$ ${formatFacultadMoneyAmount(number)}`
}

const formatFacultadMoneyAmount = value => {
  const number = Number(value)
  if (!Number.isFinite(number)) {
    return ''
  }

  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(number)
}

const renderFacultadItemMoney = value => {
  const amount = formatFacultadMoneyAmount(value)
  if (!amount) {
    return ''
  }

  return `<span class="money-symbol">$</span><span class="money-value">${escapeHtml(amount)}</span>`
}

const toFacultadNumber = value => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

const formatFacultadBillNumber = (prefijo, numero) =>
  `${String(Number(prefijo) || 0).padStart(4, '0')}-${String(Number(numero) || 0).padStart(8, '0')}`

const formatFacultadCuit = value => {
  const raw = String(value ?? '').trim()
  const digits = raw.replace(/\D/g, '')
  if (digits.length !== 11) {
    return raw
  }
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`
}

const formatFacultadInvoiceFileBaseName = invoice => {
  const tipo = String(invoice?.tipo_comprobante ?? FACULTAD_TIPO_COMPROBANTE).trim() || FACULTAD_TIPO_COMPROBANTE
  return `${tipo} ${formatFacultadBillNumber(invoice?.prefijo ?? FACULTAD_PREFIJO, invoice?.numero)}_FACULTAD`
}

const formatFacultadRemitos = value => {
  const raw = String(value ?? '').trim()
  if (!raw) {
    return ''
  }
  return raw.replace(/^remitos:\s*/i, '')
}

const getFacultadTemplateDataUrl = () => {
  const templatePath = resolveBundledResourcePath('src', 'assets', 'facultad', 'fb-template.png')
  const template = fs.readFileSync(templatePath)
  return `data:image/png;base64,${template.toString('base64')}`
}

const buildFacultadFacturasHtml = ({ invoices, includeIndex = false, includeInvoices = true }) => {
  const templateDataUrl = getFacultadTemplateDataUrl()
  const normalizedInvoices = Array.isArray(invoices) ? invoices : []

  const renderItemRows = invoice => {
    const items = Array.isArray(invoice?.items) ? invoice.items : []
    const visibleItems = items.length > 0 ? items : [{}]
    return visibleItems
      .map(item => {
        const description = String(item.denominacion ?? item.cod_item ?? '').trim()
        return `
            <div class="item-row">
              <div class="item-qty">${escapeHtml(formatFacultadNumber(item.cantidad ?? ''))}</div>
              <div class="item-description">${escapeHtml(description)}</div>
              <div class="item-price">${renderFacultadItemMoney(item.precio)}</div>
              <div class="item-total">${renderFacultadItemMoney(item.importe)}</div>
            </div>
        `
      })
      .join('')
  }

  const renderInvoice = invoice => {
    const items = Array.isArray(invoice?.items) ? invoice.items : []
    const total = items.reduce((sum, item) => sum + toFacultadNumber(item?.importe), 0)
    return `
      <section class="invoice-page">
        <img class="template" src="${templateDataUrl}" alt="" />
        <div class="erase bill-number-erase"></div>
        <div class="erase date-erase"></div>
        <div class="erase client-name-erase"></div>
        <div class="erase client-address-erase"></div>
        <div class="erase client-iva-erase"></div>
        <div class="erase client-cuit-erase"></div>
        <div class="erase payment-condition-erase"></div>
        <div class="erase item-price-currency-erase"></div>
        <div class="erase item-total-currency-erase"></div>
        <div class="erase total-erase"></div>

        <div class="field bill-number">${escapeHtml(formatFacultadBillNumber(invoice.prefijo, invoice.numero))}</div>
        <div class="field date">${escapeHtml(formatFacultadDate(invoice.fecha_operacion))}</div>
        <div class="field client-name">${escapeHtml(invoice.razon_social ?? '')}</div>
        <div class="field client-address">${escapeHtml(invoice.dom_fiscal1 ?? '')}</div>
        <div class="field client-address-extra">-</div>
        <div class="field client-iva">${escapeHtml(invoice.categoria ?? '')}</div>
        <div class="field client-cuit">${escapeHtml(formatFacultadCuit(invoice.cuit))}</div>
        <div class="field payment-condition">Contado</div>
        <div class="items">${renderItemRows(invoice)}</div>
        <div class="field remitos">${escapeHtml(formatFacultadRemitos(invoice.remitos_facturados))}</div>
        <div class="field total">${escapeHtml(formatFacultadMoney(total).replace('$ ', ''))}</div>
        <div class="field cae-number">${escapeHtml(invoice.cae ?? '')}</div>
        <div class="field cae-date">${escapeHtml(formatFacultadDate(invoice.fecha_vencimiento_cae))}</div>
      </section>
    `
  }

  const renderIndex = () => {
    const rows = [...normalizedInvoices]
      .sort((left, right) => Number(left?.numero) - Number(right?.numero))
      .map(invoice => {
        return `
          <tr>
            <td>${escapeHtml(`${String(invoice?.tipo_comprobante || FACULTAD_TIPO_COMPROBANTE).trim()}/${Number(invoice?.prefijo) || FACULTAD_PREFIJO}-${Number(invoice?.numero) || ''}`)}</td>
            <td>${escapeHtml(`${invoice?.cod_cliente ?? '-'} / ${invoice?.nro_lugar_entrega ?? '-'}`)}</td>
          </tr>
        `
      })
      .join('')

    return `
      <section class="index-page">
        <h1>Listado de facturas Facultad</h1>
        <p>Referencia de cliente y punto de entrega. No forma parte de los comprobantes fiscales.</p>
        <table class="index-table">
          <thead>
            <tr><th>Factura</th><th>Cliente / punto de entrega</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </section>
    `
  }

  const pageMarkup = includeInvoices ? normalizedInvoices.map(renderInvoice).join('') : ''
  const indexMarkup = includeIndex ? renderIndex() : ''

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <title>Facultad FB ${FACULTAD_PREFIJO}</title>
    <style>
      @page { size: A5 landscape; margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; color: #111; }
      body { font-family: Arial, Helvetica, sans-serif; }
      * { box-sizing: border-box; }
      .invoice-page {
        position: relative;
        width: 210mm;
        height: 148mm;
        page-break-after: always;
        overflow: hidden;
        background: #fff;
        font-size: 8.6pt;
      }
      .invoice-page:last-child { page-break-after: auto; }
      .template {
        position: absolute;
        inset: 0;
        width: 210mm;
        height: 148mm;
        display: block;
      }
      .erase { position: absolute; background: #fff; }
      .field {
        position: absolute;
        font-size: 8.8pt;
        line-height: 1.15;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .bill-number-erase { left: 153.9mm; top: 15.8mm; width: 25.8mm; height: 4.3mm; }
      .date-erase { left: 153.9mm; top: 21.3mm; width: 18.6mm; height: 4.3mm; }
      .client-name-erase { left: 30.6mm; top: 44.2mm; width: 54.6mm; height: 3.8mm; }
      .client-address-erase { left: 30.6mm; top: 48.5mm; width: 22.2mm; height: 3.8mm; }
      .client-iva-erase { left: 156.4mm; top: 44.2mm; width: 9.8mm; height: 3.8mm; }
      .client-cuit-erase { left: 156.4mm; top: 48.2mm; width: 20mm; height: 3.8mm; }
      .payment-condition-erase { left: 156.4mm; top: 52.35mm; width: 22.5mm; height: 3.8mm; }
      .total-erase { left: 172.8mm; top: 130.1mm; width: 17mm; height: 4.4mm; }
      .bill-number { left: 154.33mm; top: 16.09mm; width: 25mm; font-size: 10.1pt; font-weight: 400; }
      .date { left: 154.33mm; top: 21.58mm; width: 18mm; font-size: 10.1pt; font-weight: 400; }
      .client-name { left: 31mm; top: 44.29mm; width: 54mm; font-size: 7.6pt; font-weight: 400; }
      .client-address { left: 31mm; top: 48.82mm; width: 22mm; font-size: 7.6pt; font-weight: 400; }
      .client-address-extra { left: 31mm; top: 53.08mm; width: 4mm; font-size: 7.6pt; font-weight: 400; }
      .client-iva { left: 156.96mm; top: 44.22mm; width: 10mm; font-size: 7.6pt; font-weight: 400; }
      .client-cuit { left: 156.96mm; top: 48.19mm; width: 20mm; font-size: 7.6pt; font-weight: 400; }
      .payment-condition { left: 156.96mm; top: 52.37mm; width: 18mm; font-size: 7.6pt; font-weight: 400; }
      .item-price-currency-erase { left: 150.4mm; top: 65.9mm; width: 15.6mm; height: 4.2mm; }
      .item-total-currency-erase { left: 172.5mm; top: 65.9mm; width: 18.8mm; height: 4.2mm; }
      .items { position: absolute; left: 0; top: 66.45mm; width: 210mm; font-size: 7.6pt; }
      .item-row { position: relative; height: 5.2mm; }
      .item-row > div { position: absolute; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .item-qty { left: 21.35mm; width: 3.4mm; text-align: right; }
      .item-description { left: 25.41mm; width: 115mm; }
      .item-price { left: 150.95mm; width: 15mm; text-align: left; }
      .item-total { left: 173.05mm; width: 18mm; text-align: left; }
      .money-symbol, .money-value { display: inline-block; }
      .money-value { margin-left: 2.26mm; }
      .remitos { left: 12.67mm; top: 114.15mm; width: 132mm; font-size: 5.85pt; white-space: normal; overflow-wrap: anywhere; }
      .total { left: 173.14mm; top: 130.5mm; width: 17mm; text-align: left; font-size: 9pt; font-weight: 700; }
      .cae-number { left: 52.3mm; top: 140.22mm; width: 50mm; font-size: 9.8pt; font-weight: 700; }
      .cae-date { left: 146.9mm; top: 140.22mm; width: 32mm; font-size: 9.8pt; font-weight: 700; }

      .index-page {
        width: 210mm;
        min-height: 148mm;
        padding: 9mm 10mm;
        page-break-after: always;
        font-size: 8pt;
      }
      .index-page h1 { margin: 0 0 1.5mm; font-size: 15pt; }
      .index-page p { margin: 0 0 5mm; color: #444; font-size: 8pt; }
      .index-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      .index-table th, .index-table td { border: 1px solid #777; padding: 1.4mm 1.6mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
      .index-table th { background: #e8e8e8; font-weight: 700; }
      .index-table thead { display: table-header-group; }
      .index-table tr { page-break-inside: avoid; }
      .index-table th:nth-child(1) { width: 45%; }
      .index-table th:nth-child(2) { width: 55%; }
    </style>
  </head>
  <body>${indexMarkup}${pageMarkup}</body>
</html>`
}

const printFacultadHtmlToPdfBuffer = async html => {
  // The Faculty template is embedded as a PNG. A batch can exceed Chromium's
  // data: URL limit, so load a temporary local document instead.
  const tempDirectory = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'patnav-facultad-'))
  const htmlPath = path.join(tempDirectory, 'facultad.html')
  await fs.promises.writeFile(htmlPath, html, 'utf8')

  const pdfWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  })

  try {
    await pdfWindow.loadFile(htmlPath)
    return await pdfWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A5',
      landscape: true,
      preferCSSPageSize: true
    })
  } finally {
    pdfWindow.destroy()
    await fs.promises.rm(tempDirectory, { recursive: true, force: true })
  }
}

// Polls the renderer dev server until it responds so Electron can load it without failing.
const waitForRenderer = async (targetUrl, { timeout = 30000, interval = 250 } = {}) => {
  const deadline = Date.now() + timeout
  const parsed = new URL(targetUrl)
  const client = parsed.protocol === 'https:' ? https : http

  const tryConnect = () =>
    new Promise((resolve, reject) => {
      const request = client.request(
        {
          method: 'HEAD',
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname || '/'}${parsed.search || ''}`
        },
        response => {
          response.destroy()
          resolve()
        }
      )

      request.on('error', reject)
      request.setTimeout(interval, () => {
        request.destroy(new Error('timeout'))
      })
      request.end()
    })

  while (Date.now() < deadline) {
    try {
      await tryConnect()
      return
    } catch (error) {
      await sleep(interval)
    }
  }

  throw new Error(`Timed out waiting for renderer dev server at ${targetUrl}`)
}

class PythonBridge {
  constructor(executablePath, args = []) {
    this.executablePath = executablePath
    this.args = args
    const resourcesRoot = getResourcesRoot()
    this.process = spawn(executablePath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      cwd: resourcesRoot,
      env: {
        ...process.env,
        ELECTRON_RESOURCES_PATH: resourcesRoot
      }
    })
    this.buffer = ''
    this.queue = []
    this.current = null
    this.exited = false

    if (this.process.stdout) {
      this.process.stdout.setEncoding('utf-8')
      this.process.stdout.on('data', chunk => this._handleStdout(chunk))
    }

    if (this.process.stderr) {
      this.process.stderr.setEncoding('utf-8')
      this.process.stderr.on('data', data => {
        console.error(`[python] ${data.trim()}`)
      })
    }

    this.process.on('exit', (code, signal) => {
      const reason = signal ? `signal ${signal}` : `exit code ${code}`
      this._abort(new Error(`Python bridge terminated (${reason})`))
    })

    this.process.on('error', err => {
      this._abort(err)
    })
  }

  isRunning() {
    return Boolean(this.process) && !this.exited
  }

  call(cmd, params = []) {
    if (!this.isRunning()) {
      return Promise.reject(new Error('Python bridge is not running'))
    }

    return new Promise((resolve, reject) => {
      this.queue.push({ cmd, params, resolve, reject })
      this._flush()
    })
  }

  dispose() {
    if (!this.process || this.exited) {
      return
    }

    try {
      this.process.stdin?.write(`${JSON.stringify({ cmd: 'exit' })}\n`)
    } catch (err) {
      console.error('Failed to signal python bridge exit:', err)
    }

    setTimeout(() => {
      if (this.process && !this.process.killed) {
        this.process.kill()
      }
    }, 1000)
  }

  _flush() {
    if (!this.isRunning() || this.current || this.queue.length === 0) {
      return
    }

    const next = this.queue.shift()
    if (!next) {
      return
    }

    this.current = next

    try {
      const payload = JSON.stringify({ cmd: next.cmd, params: next.params })
      this.process.stdin?.write(`${payload}\n`)
    } catch (error) {
      const toReject = this.current
      this.current = null
      toReject?.reject(error)
      this._flush()
    }
  }

  _handleStdout(chunk) {
    this.buffer += chunk
    let newlineIndex = this.buffer.indexOf('\n')

    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim()
      this.buffer = this.buffer.slice(newlineIndex + 1)

      if (line) {
        this._handleResponse(line)
      }

      newlineIndex = this.buffer.indexOf('\n')
    }
  }

  _handleResponse(line) {
    const active = this.current
    this.current = null

    if (!active) {
      console.warn('Unexpected python response with no active request')
      return
    }

    try {
      const parsed = JSON.parse(line)
      active.resolve(parsed)
    } catch (error) {
      active.reject(new Error(`Invalid JSON from python: ${line}`))
    } finally {
      this._flush()
    }
  }

  _abort(error) {
    if (this.exited) {
      return
    }

    this.exited = true

    if (this.current) {
      this.current.reject(error)
      this.current = null
    }

    while (this.queue.length > 0) {
      const pending = this.queue.shift()
      pending?.reject(error)
    }

    if (this.process && !this.process.killed) {
      this.process.kill()
    }

    this.process = null
  }
}

let pythonBridge = null

const resolveDevPythonBridge = () => {
  const forcePythonBridge = process.env.PATNAV_USE_PYTHON_BRIDGE === '1'
  if ((!isDev && !forcePythonBridge) || process.platform === 'win32') {
    return null
  }

  const scriptPath = path.join(__dirname, 'script.py')
  if (!fs.existsSync(scriptPath)) {
    return null
  }

  return {
    executablePath: process.env.PATNAV_PYTHON || 'python3',
    args: [scriptPath]
  }
}

const resolveScriptPath = () => {
  const scriptNames = process.platform === 'win32' ? ['script.exe'] : ['script']
  const candidates = []

  const addCandidates = basePath => {
    scriptNames.forEach(name => {
      candidates.push(path.join(basePath, name))
    })
  }

  if (app.isPackaged) {
    addCandidates(process.resourcesPath)
  }

  addCandidates(path.join(__dirname, 'release'))
  addCandidates(__dirname)

  const match = candidates.find(candidate => fs.existsSync(candidate))
  if (!match) {
    throw new Error(`Unable to locate bridge executable (${scriptNames.join(', ')})`)
  }

  return match
}

const resolveBridgeCommand = () => {
  const devPythonBridge = resolveDevPythonBridge()
  if (devPythonBridge && process.env.PATNAV_USE_BINARY_BRIDGE !== '1') {
    return devPythonBridge
  }

  return {
    executablePath: resolveScriptPath(),
    args: []
  }
}

const getPythonBridge = () => {
  if (pythonBridge && pythonBridge.isRunning()) {
    return pythonBridge
  }

  const bridgeCommand = resolveBridgeCommand()
  pythonBridge = new PythonBridge(bridgeCommand.executablePath, bridgeCommand.args)
  return pythonBridge
}

const registerPythonHandler = (channel, command, options = {}) => {
  const { mapPayload, validate } = options

  ipcMain.handle(channel, async (_event, payload) => {
    const safePayload = payload ?? {}

    if (validate) {
      const validationError = validate(safePayload)
      if (validationError) {
        return validationError
      }
    }

    const rawParams = mapPayload ? mapPayload(safePayload) : []
    const params = Array.isArray(rawParams)
      ? rawParams
      : rawParams === undefined || rawParams === null
        ? []
        : [rawParams]

    return getPythonBridge().call(command, params)
  })
}

const normalizeAbonosDate = (value, fieldName) => {
  const raw = String(value ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new Error(`${fieldName} debe usar formato YYYY-MM-DD.`)
  }
  return raw
}

const normalizeAbonosLimit = value => {
  const parsed = Number.parseInt(String(value ?? '25'), 10)
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1000) {
    throw new Error('El limite debe estar entre 1 y 1000.')
  }
  return parsed
}

const normalizeCuentaCorrientePeriod = value => {
  const raw = String(value ?? '').trim()
  if (!/^\d{4}-\d{2}$/.test(raw)) {
    throw new Error('Periodo debe usar formato YYYY-MM.')
  }
  return raw
}

const buildAbonosRuntime = payload => {
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()

  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })

  const repository = new AbonoRepository(sql)
  const provider = new ArcaApiProvider({
    environment: runtime.environment,
    representada: payload?.representada || process.env.ARCA_REPRESENTADA_CUIT || '20220334857',
    ptoVta: runtime.ptoVtaElectronico,
    concepto: 2,
    fechaHomologacion: payload?.fechaEmision,
    legacyPriceMode: 'gross'
  })
  const service = new AbonoAuthorizationService({ repository, provider })

  return { runtime, sql, service }
}

const buildAbonosPayload = payload => ({
  desde: normalizeAbonosDate(payload?.desde, 'Desde'),
  hasta: normalizeAbonosDate(payload?.hasta, 'Hasta'),
  limit: normalizeAbonosLimit(payload?.limit),
  fechaHomologacion: payload?.fechaEmision ? normalizeAbonosDate(payload.fechaEmision, 'Fecha emision') : undefined,
  selectedCandidates: Array.isArray(payload?.selectedCandidates)
    ? payload.selectedCandidates.map(candidate => ({
        codCliente: Number(candidate?.codCliente),
        nroLugarEntrega: Number(candidate?.nroLugarEntrega)
      }))
    : undefined,
  allowExtensions: payload?.allowExtensions === true
})

const EMAIL_BILL_TYPES = new Set(['FA', 'FB'])
const EMAIL_BILL_PREFIXES = new Set([7, 8])
const emailIsValid = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim())

const normalizeEmailBillFilter = payload => {
  const types = Array.isArray(payload?.types) ? payload.types : ['FA', 'FB']
  const prefixes = Array.isArray(payload?.prefixes) ? payload.prefixes : [7, 8]
  const normalizedTypes = [...new Set(types.map(value => String(value || '').trim().toUpperCase()).filter(value => EMAIL_BILL_TYPES.has(value)))]
  const normalizedPrefixes = [...new Set(prefixes.map(value => Number(value)).filter(value => EMAIL_BILL_PREFIXES.has(value)))]
  const from = payload?.numeroDesde === '' || payload?.numeroDesde === undefined ? null : Number(payload.numeroDesde)
  const to = payload?.numeroHasta === '' || payload?.numeroHasta === undefined ? null : Number(payload.numeroHasta)
  if (from !== null && (!Number.isInteger(from) || from <= 0)) throw new Error('Numero desde invalido.')
  if (to !== null && (!Number.isInteger(to) || to <= 0)) throw new Error('Numero hasta invalido.')
  if (from !== null && to !== null && from > to) throw new Error('Numero desde no puede superar numero hasta.')
  const clients = String(payload?.clientes || '').split(/[\s,;]+/).filter(Boolean).map(Number)
  if (clients.some(value => !Number.isInteger(value) || value <= 0)) throw new Error('Clientes debe contener codigos numericos separados por coma.')
  const normalizeDate = (value, label) => {
    const raw = String(value || '').trim()
    if (!raw) return null
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error(`${label} debe usar formato YYYY-MM-DD.`)
    return raw
  }
  const fechaDesde = normalizeDate(payload?.fechaDesde, 'Fecha desde')
  const fechaHasta = normalizeDate(payload?.fechaHasta, 'Fecha hasta')
  if (fechaDesde && fechaHasta && fechaDesde > fechaHasta) throw new Error('Fecha desde no puede ser posterior a fecha hasta.')
  return {
    types: normalizedTypes.length ? normalizedTypes : ['FA', 'FB'],
    prefixes: normalizedPrefixes.length ? normalizedPrefixes : [7, 8],
    from,
    to,
    clients: [...new Set(clients)],
    fechaDesde,
    fechaHasta
  }
}

const invoiceEmailKey = entry => `${String(entry?.tipo || '').trim().toUpperCase()}/${Number(entry?.prefijo)}-${Number(entry?.numero)}`

const listEmailDeliveryRegister = payload => {
  const filter = normalizeEmailBillFilter(payload)
  const page = Math.max(Number.parseInt(String(payload?.page || 1), 10) || 1, 1)
  const pageSize = [50, 100].includes(Number(payload?.pageSize)) ? Number(payload.pageSize) : 50
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const typeList = filter.types.map(value => `'${value}'`).join(',')
  const prefixList = filter.prefixes.join(',')
  const clauses = [
    `LTRIM(RTRIM(v.tipo_comprobante)) IN (${typeList})`,
    `v.prefijo IN (${prefixList})`,
    `NULLIF(LTRIM(RTRIM(v.cae)), '') IS NOT NULL`,
    `COALESCE(LTRIM(RTRIM(v.Mcampo_control)), '') <> 'N'`,
    filter.from !== null ? `v.numero >= ${filter.from}` : '',
    filter.to !== null ? `v.numero <= ${filter.to}` : '',
    filter.clients.length ? `v.cod_cliente IN (${filter.clients.join(',')})` : '',
    filter.fechaDesde ? `CONVERT(date, v.fecha_operacion) >= '${filter.fechaDesde}'` : '',
    filter.fechaHasta ? `CONVERT(date, v.fecha_operacion) <= '${filter.fechaHasta}'` : ''
  ].filter(Boolean).join('\n  AND ')
  const total = Number(sql.queryJson(`
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SELECT COUNT_BIG(*) AS total
FROM dbo.Ventas AS v
WHERE ${clauses}
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`)?.total || 0)
  const offset = (page - 1) * pageSize
  const bills = sql.queryJson(`
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SELECT
  LTRIM(RTRIM(v.tipo_comprobante)) AS tipo,
  CAST(v.prefijo AS int) AS prefijo,
  CAST(v.numero AS int) AS numero,
  CAST(v.cod_cliente AS int) AS cod_cliente,
  CAST(v.nro_lugar_entrega AS int) AS nro_lugar_entrega,
  NULLIF(LTRIM(RTRIM(c.razon_social)), '') AS razon_social,
  NULLIF(LTRIM(RTRIM(le.email)), '') AS email_lugar_entrega,
  CONVERT(varchar(10), v.fecha_operacion, 23) AS fecha_operacion,
  CAST(COALESCE(SUM(vi.importe), 0) AS decimal(18, 2)) AS total,
  NULLIF(LTRIM(RTRIM(v.cae)), '') AS cae
FROM dbo.Ventas AS v
LEFT JOIN dbo.VentasItems AS vi
  ON vi.tipo_comprobante = v.tipo_comprobante AND vi.prefijo = v.prefijo AND vi.numero = v.numero
LEFT JOIN dbo.Cliente AS c ON c.cod_cliente = v.cod_cliente
LEFT JOIN dbo.LugarEntrega AS le ON le.cod_cliente = v.cod_cliente AND le.nro_lugar_entrega = v.nro_lugar_entrega
WHERE ${clauses}
GROUP BY v.tipo_comprobante, v.prefijo, v.numero, v.cod_cliente, v.nro_lugar_entrega, c.razon_social, le.email, v.fecha_operacion, v.cae
ORDER BY v.fecha_operacion DESC, v.prefijo DESC, v.tipo_comprobante, v.numero DESC
OFFSET ${offset} ROWS FETCH NEXT ${pageSize} ROWS ONLY
FOR JSON PATH, INCLUDE_NULL_VALUES;
`) || []
  const latestEvents = new Map()
  for (const entry of listEmailEvents()) {
    const key = invoiceEmailKey(entry)
    if (!latestEvents.has(key)) latestEvents.set(key, entry)
  }
  const entries = bills.map(bill => {
    const event = latestEvents.get(invoiceEmailKey(bill))
    return {
      ...bill,
      id: event?.id || `sin-envio:${invoiceEmailKey(bill)}`,
      logId: event?.id || null,
      operation: event?.operation || null,
      occurredAt: event?.occurredAt || null,
      environment: event?.environment || 'produccion',
      representada: event?.representada || String(process.env.ARCA_REPRESENTADA_CUIT || '20220334857'),
      cbteTipo: event?.cbteTipo || (bill.tipo === 'FA' ? 1 : 6),
      destinatario: event?.destinatario || bill.email_lugar_entrega || null,
      estado: event?.estado || 'not_sent',
      error: event?.error || null,
      pdfUrl: event?.pdfUrl || null
    }
  })
  return { entries, total, page, pageSize, totalPages: Math.max(Math.ceil(total / pageSize), 1) }
}

const listEmailBillCandidates = payload => {
  const filter = normalizeEmailBillFilter(payload)
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const typeList = filter.types.map(value => `'${value}'`).join(',')
  const prefixList = filter.prefixes.join(',')
  const range = [filter.from !== null ? `AND v.numero >= ${filter.from}` : '', filter.to !== null ? `AND v.numero <= ${filter.to}` : ''].filter(Boolean).join('\n')
  const clientClause = filter.clients.length ? `AND v.cod_cliente IN (${filter.clients.join(',')})` : ''
  return sql.queryJson(`
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SELECT TOP (1000)
  LTRIM(RTRIM(v.tipo_comprobante)) AS tipo,
  CAST(v.prefijo AS int) AS prefijo,
  CAST(v.numero AS int) AS numero,
  CAST(v.cod_cliente AS int) AS cod_cliente,
  CAST(v.nro_lugar_entrega AS int) AS nro_lugar_entrega,
  NULLIF(LTRIM(RTRIM(c.razon_social)), '') AS razon_social,
  NULLIF(LTRIM(RTRIM(le.email)), '') AS email_lugar_entrega,
  CONVERT(varchar(10), v.fecha_operacion, 23) AS fecha_operacion,
  CAST(COALESCE(SUM(vi.importe), 0) AS decimal(18, 2)) AS total,
  NULLIF(LTRIM(RTRIM(v.cae)), '') AS cae
FROM dbo.Ventas AS v
LEFT JOIN dbo.VentasItems AS vi
  ON vi.tipo_comprobante = v.tipo_comprobante AND vi.prefijo = v.prefijo AND vi.numero = v.numero
LEFT JOIN dbo.Cliente AS c ON c.cod_cliente = v.cod_cliente
LEFT JOIN dbo.LugarEntrega AS le ON le.cod_cliente = v.cod_cliente AND le.nro_lugar_entrega = v.nro_lugar_entrega
WHERE LTRIM(RTRIM(v.tipo_comprobante)) IN (${typeList})
  AND v.prefijo IN (${prefixList})
  AND NULLIF(LTRIM(RTRIM(v.cae)), '') IS NOT NULL
  ${range}
  ${clientClause}
GROUP BY v.tipo_comprobante, v.prefijo, v.numero, v.cod_cliente, v.nro_lugar_entrega, c.razon_social, le.email, v.fecha_operacion, v.cae
ORDER BY v.prefijo, v.tipo_comprobante, v.numero DESC
FOR JSON PATH, INCLUDE_NULL_VALUES;
`) || []
}

const getEmailBillDetail = entry => {
  const tipo = String(entry?.tipo || '').trim().toUpperCase()
  const prefijo = Number(entry?.prefijo)
  const numero = Number(entry?.numero)
  if (!['FA', 'FB', 'NA', 'NB'].includes(tipo) || ![7, 8].includes(prefijo) || !Number.isInteger(numero) || numero <= 0) return null
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  return sql.queryJson(`
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SELECT TOP (1)
  CAST(v.cod_cliente AS int) AS cod_cliente, CAST(v.nro_lugar_entrega AS int) AS nro_lugar_entrega,
  NULLIF(LTRIM(RTRIM(c.razon_social)), '') AS razon_social,
  CONVERT(varchar(10), v.fecha_operacion, 23) AS fecha_operacion,
  NULLIF(LTRIM(RTRIM(v.cae)), '') AS cae,
  CAST(COALESCE(SUM(vi.importe), 0) AS decimal(18, 2)) AS total
FROM dbo.Ventas AS v
LEFT JOIN dbo.VentasItems AS vi ON vi.tipo_comprobante = v.tipo_comprobante AND vi.prefijo = v.prefijo AND vi.numero = v.numero
LEFT JOIN dbo.Cliente AS c ON c.cod_cliente = v.cod_cliente
WHERE LTRIM(RTRIM(v.tipo_comprobante)) = '${tipo}' AND v.prefijo = ${prefijo} AND v.numero = ${numero}
GROUP BY v.cod_cliente, v.nro_lugar_entrega, c.razon_social, v.fecha_operacion, v.cae
FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES;
`) || null
}

const buildCuentaCorrienteRuntime = payload => {
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()

  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })

  const provider = new ArcaApiProvider({
    environment: runtime.environment,
    representada: payload?.representada || process.env.ARCA_REPRESENTADA_CUIT || '20220334857',
    ptoVta: runtime.ptoVtaElectronico,
    concepto: 1,
    fechaHomologacion: payload?.fechaEmision,
    legacyPriceMode: 'gross'
  })
  const repository = new CuentaCorrienteRepository(sql)
  const service = new CuentaCorrienteAuthorizationService({ repository, provider })
  return { runtime, sql, service }
}

const buildCuentaCorrientePayload = payload => ({
  periodo: normalizeCuentaCorrientePeriod(payload?.periodo),
  fechaEmision: normalizeAbonosDate(payload?.fechaEmision, 'Fecha emision'),
  limit: normalizeAbonosLimit(payload?.limit),
  selectedCandidates: Array.isArray(payload?.selectedCandidates)
    ? payload.selectedCandidates.map(candidate => ({
        codCliente: Number(candidate?.codCliente),
        nroLugarEntrega: Number(candidate?.nroLugarEntrega),
        difConsumo: candidate?.difConsumo === undefined || candidate?.difConsumo === ''
          ? 0
          : Number(candidate.difConsumo)
      }))
    : []
})

const buildFacultadBillingRuntime = payload => {
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()

  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  return { runtime, sql, service: new FacultadBillingService(sql) }
}

const buildFacultadBillingPayload = payload => ({
  periodo: normalizeCuentaCorrientePeriod(payload?.periodo),
  precio20: payload?.precio20,
  topeFactura: payload?.topeFactura
})

const buildMovimientosRuntime = payload => {
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()

  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })

  const repository = new MovimientosRepository(sql)
  const service = new MovimientosService({ repository })

  return { runtime, sql, service }
}

const buildClientOnboardingRuntime = () => {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  return new ClientOnboardingRepository(sql)
}

const movimientosHandler = (channel, action) => {
  ipcMain.handle(channel, async (_event, payload) => {
    try {
      if (action === 'previewDeleteMovement' || action === 'deleteMovement') {
        const response = await runMovementDeletion(action, payload || {})
        if (response.error) throw new Error(response.details || 'No se pudo completar la eliminacion.')
        return response
      }
      const { runtime, sql, service } = buildMovimientosRuntime(payload)
      const result = await service[action](payload || {})
      return {
        environment: runtime.environment,
        db: sql.getConnectionSummary(),
        result
      }
    } catch (error) {
      console.error(`Failed movimientos handler ${channel}:`, error)
      return {
        error: 'movimientos_failed',
        details: getUserFacingError(error, 'No se pudo completar la operacion.')
      }
    }
  })
}

movimientosHandler('movimientos:initial_data', 'getInitialData')
movimientosHandler('movimientos:search_locations', 'searchLocations')
movimientosHandler('movimientos:account_state', 'getAccountState')
movimientosHandler('movimientos:venta_items', 'getVentaItems')
movimientosHandler('movimientos:credit_invoices', 'getCreditInvoices')
movimientosHandler('movimientos:available_abonos', 'getAvailableAbonos')
movimientosHandler('movimientos:pending_ventas', 'getPendingVentas')
movimientosHandler('movimientos:suggested_number', 'getSuggestedNumber')
movimientosHandler('movimientos:preview', 'previewOperation')
movimientosHandler('movimientos:save', 'saveOperation')
movimientosHandler('movimientos:preview_delete', 'previewDeleteMovement')
movimientosHandler('movimientos:delete', 'deleteMovement')

ipcMain.handle('fiscal:preview_backlog', async (_event, payload) => {
  try {
    if (payload?.environment !== 'produccion') {
      return { error: 'invalid_environment', details: 'La previsualizacion fiscal solo esta habilitada en produccion.' }
    }
    const runtime = getArcaRuntimeConfig('produccion')
    const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
    assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
    const service = new FiscalBacklogAuthorizationService({
      sql,
      representada: payload?.representada || process.env.ARCA_REPRESENTADA_CUIT || '20220334857'
    })
    const result = service.preview({ desde: payload?.desde, hasta: payload?.hasta })
    return { environment: runtime.environment, db: sql.getConnectionSummary(), result }
  } catch (error) {
    console.error('Failed fiscal backlog preview:', error)
    return {
      error: 'fiscal_backlog_preview_failed',
      details: getUserFacingError(error, 'No se pudo previsualizar las facturas pendientes.')
    }
  }
})

ipcMain.handle('fiscal:authorize_backlog', async (_event, payload) => {
  try {
    if (payload?.environment !== 'produccion') {
      return { error: 'invalid_environment', details: 'La regularizacion fiscal solo esta habilitada en produccion.' }
    }
    const runtime = getArcaRuntimeConfig('produccion')
    const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
    assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
    const service = new FiscalBacklogAuthorizationService({
      sql,
      representada: payload?.representada || process.env.ARCA_REPRESENTADA_CUIT || '20220334857'
    })
    const result = await service.processAll({
      confirmation: payload?.confirmation,
      desde: payload?.desde,
      hasta: payload?.hasta
    })
    return { environment: runtime.environment, db: sql.getConnectionSummary(), result }
  } catch (error) {
    console.error('Failed fiscal backlog authorization:', error)
    return {
      error: 'fiscal_backlog_failed',
      details: getUserFacingError(error, 'No se pudieron autorizar las facturas pendientes.')
    }
  }
})

const buildDispensersRuntime = payload => {
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()

  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const repository = new DispensersRepository(sql)
  const service = new DispensersService({ repository })
  return { runtime, sql, service }
}

const dispensersHandler = (channel, action) => {
  ipcMain.handle(channel, async (_event, payload) => {
    try {
      const { runtime, sql, service } = buildDispensersRuntime(payload)
      const result = await service[action](payload || {})
      return { environment: runtime.environment, db: sql.getConnectionSummary(), result }
    } catch (error) {
      console.error(`Failed dispensers handler ${channel}:`, error)
      return {
        error: 'dispensers_failed',
        details: getUserFacingError(error, 'No se pudo completar el movimiento de dispenser.')
      }
    }
  })
}

dispensersHandler('dispensers:initial_data', 'getInitialData')
dispensersHandler('dispensers:search_locations', 'searchLocations')
dispensersHandler('dispensers:client_dispensers', 'getClientDispensers')
dispensersHandler('dispensers:dispenser', 'getDispenser')
dispensersHandler('dispensers:preview', 'previewOperation')
dispensersHandler('dispensers:save', 'saveOperation')

ipcMain.handle('abonos:preview', async (_event, payload) => {
  try {
    const { runtime, sql, service } = buildAbonosRuntime(payload)
    const request = buildAbonosPayload(payload)
    const preflight = service.buildPendingFiscalPreflight().buildPreview({
      targetDate: request.fechaHomologacion || request.desde
    })

    if (request.allowExtensions) {
      const batch = service.buildBatchPreview(request)
      const candidatos = [
        ...batch.previews.map(preview => {
          const action = preview.billingAction
          const existing = preview.existingAbonoToUpdate
          const motivo = action === 'actualizar_f4'
            ? `Se actualizara FC/4-${existing.numero} con los dispensers activos.`
            : action === 'ampliar_f7'
              ? `Se creara un abono F/7 adicional solo por ${preview.abono.items.reduce((sum, item) => sum + Number(item.cantidad || 0), 0)} dispenser(es) nuevo(s).`
              : null
          return {
            cliente: preview.selectedCandidate.cod_cliente,
            punto: preview.selectedCandidate.nro_lugar_entrega,
            razon_social: preview.selectedCandidate.razon_social,
            tipo: preview.abono.tipoComprobante,
            prefijo: preview.abono.fiscalClassification.prefijo,
            destino: preview.abono.fiscalClassification.destination,
            total: preview.totals.legacyGrossTotal,
            dispensers: preview.abono.items.reduce((sum, item) => sum + Number(item.cantidad || 0), 0),
            items: preview.abono.items.length,
            periodo: preview.abono.periodoServicio.yyyymm,
            fecha_vencimiento: preview.abono.fechaVencimiento,
            estado: 'listo',
            motivo,
            warnings: motivo ? [motivo] : []
          }
        }),
        ...batch.discarded.map(discard => ({
          cliente: discard.cod_cliente,
          punto: discard.nro_lugar_entrega,
          razon_social: discard.razon_social,
          tipo: 'REVISAR',
          prefijo: 0,
          destino: 'revisar',
          total: 0,
          dispensers: discard.valid_dispenser_count || 0,
          items: 0,
          periodo: request.desde.slice(0, 7).replace('-', ''),
          estado: 'descartado',
          motivo: (discard.reasons || []).join('; ') || 'No se pudo preparar el abono.',
          warnings: discard.reasons || []
        }))
      ]

      return {
        modo: 'PREVIEW',
        environment: runtime.environment,
        escribe_db: false,
        llama_arca: false,
        confirmacion_requerida_para_generar:
          runtime.environment === 'produccion' ? ABONOS_PRODUCTION_CONFIRMATION : 'CONFIRMAR_ABONOS_HOMOLOGACION',
        db: sql.getConnectionSummary(),
        preflight,
        resumen: service.buildPreviewSummary(batch),
        candidatos,
        descartes: batch.discarded
      }
    }

    const rangePreview = service.repository.getRangePreview({
      desde: request.desde,
      hasta: request.hasta,
      limit: request.limit,
      periodoDate: request.desde
    })
    const evaluatedCandidates = rangePreview.candidatos || []

    return {
      modo: 'PREVIEW',
      environment: runtime.environment,
      escribe_db: false,
      llama_arca: false,
      confirmacion_requerida_para_generar:
        runtime.environment === 'produccion' ? ABONOS_PRODUCTION_CONFIRMATION : 'CONFIRMAR_ABONOS_HOMOLOGACION',
      db: sql.getConnectionSummary(),
      preflight,
      resumen: service.buildPreviewSummaryFromRange(rangePreview.resumen || {}),
      candidatos: evaluatedCandidates.map(candidate => ({
        cliente: candidate.cod_cliente,
        punto: candidate.nro_lugar_entrega,
        razon_social: candidate.razon_social,
        tipo: candidate.tipo_comprobante,
        prefijo: candidate.prefijo_destino,
        destino: candidate.destino_facturacion,
        total: candidate.total_bruto,
        dispensers: candidate.dispensers,
        items: candidate.items,
        periodo: candidate.periodo,
        fecha_vencimiento: candidate.fecha_vencimiento,
        estado: candidate.estado_preview,
        motivo: candidate.motivo_preview,
        warnings: candidate.motivo_preview ? [candidate.motivo_preview] : []
      })),
      descartes: []
    }
  } catch (error) {
    console.error('Failed to preview abonos:', error)
    return {
      error: 'abonos_preview_failed',
      details: getUserFacingError(error, 'No se pudo generar el preview de abonos.')
    }
  }
})

ipcMain.handle('abonos:generate', async (_event, payload) => {
  try {
    if (payload?.environment !== 'produccion') {
      return { error: 'invalid_environment', details: 'La generacion desde UI esta habilitada solo para produccion.' }
    }
    if (payload?.confirmation !== ABONOS_PRODUCTION_CONFIRMATION) {
      return { error: 'confirmation_required', details: 'Confirmacion explicita invalida.' }
    }

    const { runtime, service } = buildAbonosRuntime(payload)
    const request = buildAbonosPayload(payload)
    const result = await service.processBatch(request)

    return {
      modo: 'CONFIRMADO_PRODUCCION',
      environment: runtime.environment,
      resumen: result.summary,
      resultados: result.results
    }
  } catch (error) {
    console.error('Failed to generate abonos:', error)
    return {
      error: 'abonos_generate_failed',
      details: getUserFacingError(error, 'No se pudo generar el lote de abonos.')
    }
  }
})

ipcMain.handle('emails:list_log', async () => {
  try {
    return { entries: listEmailEvents() }
  } catch (error) {
    return { error: 'email_log_failed', details: getUserFacingError(error, 'No se pudo leer el historial de emails.') }
  }
})

ipcMain.handle('emails:list_register', async (_event, payload) => {
  try {
    return listEmailDeliveryRegister(payload)
  } catch (error) {
    return { error: 'email_register_failed', details: getUserFacingError(error, 'No se pudo consultar el registro de envios.') }
  }
})

ipcMain.handle('emails:bill_detail', async (_event, payload) => {
  try {
    return { detail: getEmailBillDetail(payload) }
  } catch (error) {
    return { error: 'email_bill_detail_failed', details: getUserFacingError(error, 'No se pudo consultar el comprobante.') }
  }
})

ipcMain.handle('emails:list_candidates', async (_event, payload) => {
  try {
    return { entries: listEmailBillCandidates(payload) }
  } catch (error) {
    return { error: 'email_candidates_failed', details: getUserFacingError(error, 'No se pudieron buscar los comprobantes.') }
  }
})

ipcMain.handle('emails:resend', async (_event, payload) => {
  try {
    const documents = Array.isArray(payload?.documents) ? payload.documents.slice(0, 200) : []
    if (!documents.length) throw new Error('Seleccione al menos un comprobante.')
    const overrideEmail = String(payload?.email || '').trim()
    if (overrideEmail && !emailIsValid(overrideEmail)) throw new Error('El email de destino no es valido.')
    const representada = String(payload?.representada || process.env.ARCA_REPRESENTADA_CUIT || '20220334857').replace(/\D/g, '')
    const results = []
    for (const document of documents) {
      const tipo = String(document?.tipo || '').trim().toUpperCase()
      const cbteTipo = Number(document?.cbteTipo || (tipo === 'FA' ? 1 : tipo === 'FB' ? 6 : tipo === 'NA' ? 3 : tipo === 'NB' ? 8 : 0))
      const prefijo = Number(document?.prefijo)
      const numero = Number(document?.numero)
      const recipient = overrideEmail || String(document?.email || document?.destinatario || '').trim()
      if (![1, 3, 6, 8].includes(cbteTipo) || ![7, 8].includes(prefijo) || !Number.isInteger(numero) || numero <= 0) {
        results.push({ tipo, prefijo, numero, ok: false, error: 'Comprobante invalido.' })
        continue
      }
      if (!emailIsValid(recipient)) {
        results.push({ tipo, prefijo, numero, ok: false, error: 'No tiene un email de destino valido.' })
        continue
      }
      try {
        const result = await sendInvoiceEmail({
          payload: { environment: 'produccion', representada, ptoVta: prefijo, cbteTipo, cbteNro: numero, email: recipient }
        })
        results.push({ tipo, prefijo, numero, email: recipient, ok: result.ok, status: result.response?.email?.status || null, error: result.ok ? null : result.response?.error || `HTTP ${result.statusCode}` })
      } catch (error) {
        results.push({ tipo, prefijo, numero, email: recipient, ok: false, error: getUserFacingError(error, 'No se pudo reenviar.') })
      }
    }
    return { results }
  } catch (error) {
    return { error: 'email_resend_failed', details: getUserFacingError(error, 'No se pudieron reenviar los comprobantes.') }
  }
})

ipcMain.handle('emails:refresh_status', async (_event, payload) => {
  try {
    const ids = new Set((Array.isArray(payload?.ids) ? payload.ids : []).map(value => String(value)))
    const entries = listEmailEvents().filter(entry => ids.has(String(entry.id))).slice(0, 100)
    const results = []
    for (const entry of entries) {
      try {
        const result = await getInvoiceEmailStatus({
          payload: { environment: entry.environment || 'produccion', representada: entry.representada, ptoVta: entry.prefijo, cbteTipo: entry.cbteTipo, cbteNro: entry.numero }
        })
        const email = result.response?.email || {}
        const updated = updateEmailEvent(entry.id, {
          estado: email.status || (result.ok ? entry.estado : 'failed'),
          destinatario: email.to || entry.destinatario,
          error: email.error || (result.ok ? null : `HTTP ${result.statusCode}`),
          pdfUrl: result.response?.pdfUrl || result.response?.pdf_url || entry.pdfUrl
        })
        results.push({ id: entry.id, ok: result.ok, entry: updated })
      } catch (error) {
        results.push({ id: entry.id, ok: false, error: getUserFacingError(error, 'No se pudo actualizar.') })
      }
    }
    return { results }
  } catch (error) {
    return { error: 'email_refresh_failed', details: getUserFacingError(error, 'No se pudieron actualizar los estados.') }
  }
})

ipcMain.handle('emails:open_pdf', async (_event, payload) => {
  try {
    const entry = payload?.entry || payload
    let url = String(entry?.pdfUrl || '').trim()
    if (!url) {
      const result = await getInvoicePdfUrl({
        payload: { environment: entry.environment || 'produccion', representada: entry.representada, ptoVta: entry.prefijo, cbteTipo: entry.cbteTipo, cbteNro: entry.numero }
      })
      if (!result.ok || !result.url) throw new Error('ARCA no devolvio una URL de PDF para este comprobante.')
      url = result.url
      if (entry.id) updateEmailEvent(entry.id, { pdfUrl: url })
    }
    if (!/^https:\/\//i.test(url)) throw new Error('La URL de PDF recibida no es segura.')
    await shell.openExternal(url)
    return { ok: true, url }
  } catch (error) {
    return { error: 'email_pdf_failed', details: getUserFacingError(error, 'No se pudo abrir el PDF.') }
  }
})

ipcMain.handle('cc:preview', async (_event, payload) => {
  try {
    const { runtime, sql, service } = buildCuentaCorrienteRuntime(payload)
    const request = buildCuentaCorrientePayload(payload)
    return {
      environment: runtime.environment,
      escribe_db: false,
      llama_arca: false,
      db: sql.getConnectionSummary(),
      ...service.buildPreview(request)
    }
  } catch (error) {
    console.error('Failed to preview cuenta corriente:', error)
    return {
      error: 'cc_preview_failed',
      details: getUserFacingError(error, 'No se pudo generar el preview de cuentas corrientes.')
    }
  }
})

ipcMain.handle('facultad:billing_preview', async (_event, payload) => {
  try {
    if (payload?.environment !== 'produccion') {
      return { error: 'invalid_environment', details: 'Facultad solo puede consultar NAVIERA produccion.' }
    }
    const { runtime, sql, service } = buildFacultadBillingRuntime(payload)
    const result = service.buildPreview(buildFacultadBillingPayload(payload))
    return {
      environment: runtime.environment,
      db: sql.getConnectionSummary(),
      escribe_db: false,
      llama_arca: false,
      ...result
    }
  } catch (error) {
    console.error('Failed Facultad billing preview:', error)
    return {
      error: 'facultad_billing_preview_failed',
      details: getUserFacingError(error, 'No se pudo preparar el preview de Facultad.')
    }
  }
})

ipcMain.handle('clientes:onboarding_initial_data', async () => {
  try {
    return buildClientOnboardingRuntime().getInitialData()
  } catch (error) {
    return { error: 'client_onboarding_initial_data_failed', details: getUserFacingError(error, 'No se pudieron cargar los datos de alta.') }
  }
})

ipcMain.handle('clientes:onboarding_create', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().createClient(payload)
  } catch (error) {
    return { error: 'client_onboarding_create_failed', details: getUserFacingError(error, 'No se pudo crear el cliente.') }
  }
})

ipcMain.handle('clientes:onboarding_delivery_context', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().getDeliveryPointContext(payload)
  } catch (error) {
    return { error: 'client_onboarding_delivery_context_failed', details: getUserFacingError(error, 'No se pudo consultar el cliente.') }
  }
})

ipcMain.handle('clientes:onboarding_billing_client_context', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().getBillingClientContext(payload)
  } catch (error) {
    return { error: 'client_onboarding_billing_context_failed', details: getUserFacingError(error, 'No se pudo consultar el cliente para facturacion.') }
  }
})

ipcMain.handle('clientes:onboarding_search_streets', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().searchStreets(payload)
  } catch (error) {
    return { error: 'client_onboarding_search_streets_failed', details: getUserFacingError(error, 'No se pudieron buscar calles.') }
  }
})

ipcMain.handle('clientes:onboarding_create_delivery', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().createDeliveryPoint(payload)
  } catch (error) {
    return { error: 'client_onboarding_create_delivery_failed', details: getUserFacingError(error, 'No se pudo crear el punto de entrega.') }
  }
})

ipcMain.handle('clientes:onboarding_search_route_references', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().searchRouteReferences(payload)
  } catch (error) {
    return { error: 'client_onboarding_search_route_references_failed', details: getUserFacingError(error, 'No se pudieron buscar referencias de ruta.') }
  }
})

ipcMain.handle('clientes:onboarding_reference_routes', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().getReferenceRoutes(payload)
  } catch (error) {
    return { error: 'client_onboarding_reference_routes_failed', details: getUserFacingError(error, 'No se pudieron cargar las rutas de referencia.') }
  }
})

ipcMain.handle('clientes:onboarding_preview_route', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().previewRouteAssignment(payload)
  } catch (error) {
    return { error: 'client_onboarding_preview_route_failed', details: getUserFacingError(error, 'No se pudo preparar la ruta.') }
  }
})

ipcMain.handle('clientes:onboarding_create_route', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().createRouteAssignment(payload)
  } catch (error) {
    return { error: 'client_onboarding_create_route_failed', details: getUserFacingError(error, 'No se pudo asignar la ruta.') }
  }
})

ipcMain.handle('clientes:onboarding_manage_context', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().getManagementContext(payload)
  } catch (error) {
    return { error: 'client_onboarding_manage_context_failed', details: getUserFacingError(error, 'No se pudo cargar el cliente.') }
  }
})

ipcMain.handle('clientes:onboarding_update_client', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().updateManagedClient(payload)
  } catch (error) {
    return { error: 'client_onboarding_update_client_failed', details: getUserFacingError(error, 'No se pudo actualizar el cliente.') }
  }
})

ipcMain.handle('clientes:onboarding_update_delivery', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().updateManagedDelivery(payload)
  } catch (error) {
    return { error: 'client_onboarding_update_delivery_failed', details: getUserFacingError(error, 'No se pudo actualizar el punto de entrega.') }
  }
})

ipcMain.handle('clientes:onboarding_update_dispenser', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().updateManagedDispenser(payload)
  } catch (error) {
    return { error: 'client_onboarding_update_dispenser_failed', details: getUserFacingError(error, 'No se pudo actualizar el dispenser.') }
  }
})

ipcMain.handle('clientes:onboarding_update_route', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().updateManagedRoute(payload)
  } catch (error) {
    return { error: 'client_onboarding_update_route_failed', details: getUserFacingError(error, 'No se pudo actualizar la ruta.') }
  }
})

ipcMain.handle('clientes:onboarding_preview_baja', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().previewOffboarding(payload)
  } catch (error) {
    return { error: 'client_onboarding_preview_baja_failed', details: getUserFacingError(error, 'No se pudo preparar la baja.') }
  }
})

ipcMain.handle('clientes:onboarding_execute_baja', async (_event, payload) => {
  try {
    return buildClientOnboardingRuntime().executeOffboarding(payload)
  } catch (error) {
    return { error: 'client_onboarding_execute_baja_failed', details: getUserFacingError(error, 'No se pudo registrar la baja.') }
  }
})

ipcMain.handle('cc:generate', async (_event, payload) => {
  try {
    if (payload?.environment !== 'produccion') {
      return { error: 'invalid_environment', details: 'La facturacion de cuentas corrientes desde UI esta habilitada solo para produccion.' }
    }
    if (payload?.confirmation !== CC_PRODUCTION_CONFIRMATION) {
      return { error: 'confirmation_required', details: 'Confirmacion explicita invalida.' }
    }
    const { runtime, service } = buildCuentaCorrienteRuntime(payload)
    const request = buildCuentaCorrientePayload(payload)
    const result = await service.processBatch(request)
    return { modo: 'CONFIRMADO_PRODUCCION', environment: runtime.environment, ...result }
  } catch (error) {
    console.error('Failed to generate cuenta corriente:', error)
    return {
      error: 'cc_generate_failed',
      details: getUserFacingError(error, 'No se pudo facturar el lote de cuentas corrientes.')
    }
  }
})

const createWindow = async () => {
  const win = new BrowserWindow({
    width: 1680,
    height: 1050,
    title: 'Naviera App',
    icon: path.join(__dirname, 'public', 'logo.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.removeMenu()
  win.center()

  let targetUrl = DEFAULT_URL

  if (isDev) {
    try {
      await waitForRenderer(DEV_URL)
    } catch (error) {
      console.error('Renderer dev server not detected within timeout:', error)
      targetUrl = PROD_URL
    }
  }

  try {
    await win.loadURL(targetUrl)
  } catch (error) {
    console.error('Failed to load renderer URL:', error)
  }

  return win
}

const loadHtmlInWindow = async (win, html) => {
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
  await win.loadURL(dataUrl)
}

const fetchHojaDeRutaRowsForDia = async diaRecorrido => {
  const diaValue = normalizeDiaRecorrido(diaRecorrido)
  const allowed = new Set(['L', 'M', 'X', 'J', 'V', 'S'])
  if (!allowed.has(diaValue)) {
    return {
      error: 'invalid_params',
      details: 'diaRecorrido must be one of L, M, X, J, V, S'
    }
  }

  const result = await getPythonBridge().call('traer_hoja_de_ruta_por_dia', [diaValue])
  if (result?.error) {
    return result
  }
  return { rows: Array.isArray(result?.rows) ? result.rows : [] }
}

const buildHojaDeRutaHtmlForDia = async diaRecorrido => {
  const fetchResult = await fetchHojaDeRutaRowsForDia(diaRecorrido)
  if (fetchResult?.error) {
    return fetchResult
  }

  const slots = buildHojaDeRutaSlots(fetchResult.rows ?? [])
  const pages = paginateHojaDeRutaSlots(slots)
  const html = buildHojaDeRutaHtml({ pages })
  return { html }
}

const parseFacultadRange = payload => {
  const desde = Number(payload?.desde)
  const hasta = Number(payload?.hasta)
  if (!Number.isInteger(desde) || !Number.isInteger(hasta) || desde <= 0 || hasta <= 0) {
    return {
      error: 'invalid_params',
      details: 'Desde y Hasta deben ser numeros enteros positivos.'
    }
  }
  if (desde > hasta) {
    return {
      error: 'invalid_params',
      details: 'Desde debe ser menor o igual a Hasta.'
    }
  }
  return { desde, hasta }
}

const fetchFacultadFacturas = async payload => {
  const range = parseFacultadRange(payload)
  if (range.error) {
    return range
  }

  const result = await getPythonBridge().call('traer_facultad_facturas', [
    range.desde,
    range.hasta
  ])
  if (result?.error) {
    return result
  }
  return {
    ...result,
    rows: Array.isArray(result?.rows) ? result.rows : []
  }
}

const buildFacultadFacturasHtmlForRange = async payload => {
  const fetchResult = await fetchFacultadFacturas(payload)
  if (fetchResult?.error) {
    return fetchResult
  }

  const invoices = fetchResult.rows ?? []
  if (invoices.length === 0) {
    return {
      error: 'not_found',
      details: 'No se encontraron facturas FB prefijo 7 en el rango indicado.'
    }
  }

  return { html: buildFacultadFacturasHtml({ invoices }), rows: invoices }
}

const fetchFacultadLedgerFacturas = () => {
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  return new FacultadPdfService(sql).listLedgerInvoices()
}

ipcMain.handle('facultad:list_facturas', async (_event, payload) => {
  try {
    return await fetchFacultadFacturas(payload)
  } catch (error) {
    console.error('Failed to fetch Facultad facturas:', error)
    return {
      error: 'fetch_failed',
      details: error instanceof Error ? error.message : 'No se pudieron consultar las facturas.'
    }
  }
})

ipcMain.handle('facultad:list_ledger_facturas', async () => {
  try {
    return { rows: fetchFacultadLedgerFacturas() }
  } catch (error) {
    console.error('Failed to fetch Facultad ledger facturas:', error)
    return { error: 'fetch_failed', details: getUserFacingError(error, 'No se pudieron consultar las facturas del CSV.') }
  }
})

ipcMain.handle('pdf:preview_facultad_ledger_facturas', async () => {
  try {
    const rows = fetchFacultadLedgerFacturas()
    if (!rows.length) return { error: 'not_found', details: 'No hay facturas autorizadas en el CSV.' }
    const buffer = await printFacultadHtmlToPdfBuffer(
      buildFacultadFacturasHtml({ invoices: rows, includeIndex: true })
    )
    return { base64: buffer.toString('base64'), rows }
  } catch (error) {
    console.error('Failed to generate Facultad ledger PDF preview:', error)
    return { error: 'pdf_generation_failed', details: getUserFacingError(error, 'No se pudieron generar los PDFs de Facultad.') }
  }
})

ipcMain.handle('pdf:preview_hoja_de_ruta', async (_event, payload) => {
  try {
    const diaRecorrido = payload?.diaRecorrido
    const htmlResult = await buildHojaDeRutaHtmlForDia(diaRecorrido)
    if (htmlResult?.error) {
      return htmlResult
    }

    const pdfWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    })

    try {
      await loadHtmlInWindow(pdfWindow, htmlResult.html)
      const buffer = await pdfWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        preferCSSPageSize: true
      })
      return { base64: buffer.toString('base64') }
    } finally {
      pdfWindow.destroy()
    }
  } catch (error) {
    console.error('Failed to generate Hoja de Ruta PDF preview:', error)
    return {
      error: 'pdf_generation_failed',
      details: error instanceof Error ? error.message : 'No se pudo generar el PDF.'
    }
  }
})

ipcMain.handle('pdf:preview_facultad_facturas', async (_event, payload) => {
  try {
    const htmlResult = await buildFacultadFacturasHtmlForRange(payload)
    if (htmlResult?.error) {
      return htmlResult
    }

    const buffer = await printFacultadHtmlToPdfBuffer(htmlResult.html)
    return {
      base64: buffer.toString('base64'),
      rows: htmlResult.rows
    }
  } catch (error) {
    console.error('Failed to generate Facultad PDF preview:', error)
    return {
      error: 'pdf_generation_failed',
      details: error instanceof Error ? error.message : 'No se pudo generar el PDF.'
    }
  }
})

ipcMain.handle('dialog:select_directory', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Guardar en',
      properties: ['openDirectory', 'createDirectory']
    })

    if (canceled || !filePaths?.[0]) {
      return { status: 'canceled' }
    }

    return { status: 'ok', directoryPath: filePaths[0] }
  } catch (error) {
    console.error('Failed to select directory:', error)
    return {
      error: 'select_directory_failed',
      details: error instanceof Error ? error.message : 'No se pudo seleccionar la carpeta.'
    }
  }
})

ipcMain.handle('pdf:save_facultad_facturas_to_directory', async (_event, payload) => {
  try {
    const invoices = Array.isArray(payload?.invoices) ? payload.invoices : []
    if (invoices.length === 0) {
      return { error: 'invalid_params', details: 'invoices is required' }
    }

    const directoryPath =
      typeof payload?.directoryPath === 'string' && payload.directoryPath.trim()
        ? payload.directoryPath.trim()
        : ''
    if (!directoryPath) {
      return { error: 'invalid_params', details: 'directoryPath is required' }
    }

    const stats = await fs.promises.stat(directoryPath)
    if (!stats.isDirectory()) {
      return { error: 'invalid_params', details: 'directoryPath must be a directory' }
    }

    const filePaths = []
    for (const invoice of invoices) {
      const html = buildFacultadFacturasHtml({ invoices: [invoice] })
      const buffer = await printFacultadHtmlToPdfBuffer(html)
      const fileName = `${sanitizePdfBaseName(formatFacultadInvoiceFileBaseName(invoice))}.pdf`
      const filePath = path.join(directoryPath, fileName)
      await fs.promises.writeFile(filePath, buffer)
      filePaths.push(filePath)
    }

    const indexBuffer = await printFacultadHtmlToPdfBuffer(
      buildFacultadFacturasHtml({ invoices, includeIndex: true, includeInvoices: false })
    )
    const indexFilePath = path.join(directoryPath, 'LISTADO_FACTURAS_FACULTAD.pdf')
    await fs.promises.writeFile(indexFilePath, indexBuffer)

    return {
      status: 'ok',
      saved: filePaths.length,
      filePaths,
      indexFilePath
    }
  } catch (error) {
    console.error('Failed to save Facultad PDFs:', error)
    return {
      error: 'save_failed',
      details: error instanceof Error ? error.message : 'No se pudieron guardar los PDFs.'
    }
  }
})

ipcMain.handle('pdf:print_hoja_de_ruta', async (_event, payload) => {
  try {
    const diaRecorrido = payload?.diaRecorrido
    const htmlResult = await buildHojaDeRutaHtmlForDia(diaRecorrido)
    if (htmlResult?.error) {
      return htmlResult
    }

    const printWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    })

    try {
      await loadHtmlInWindow(printWindow, htmlResult.html)
      const printResult = await new Promise(resolve => {
        printWindow.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
          resolve({ success, reason })
        })
      })
      if (!printResult.success) {
        return {
          error: 'print_failed',
          details: printResult.reason || 'No se pudo imprimir el documento.'
        }
      }
      return { status: 'ok' }
    } finally {
      printWindow.destroy()
    }
  } catch (error) {
    console.error('Failed to print Hoja de Ruta:', error)
    return {
      error: 'print_failed',
      details: error instanceof Error ? error.message : 'No se pudo imprimir el documento.'
    }
  }
})

ipcMain.handle('pdf:save_pdf_to_directory', async (_event, payload) => {
  try {
    const base64 = typeof payload?.base64 === 'string' ? payload.base64 : ''
    if (!base64) {
      return { error: 'invalid_params', details: 'base64 is required' }
    }

    const directoryPath =
      typeof payload?.directoryPath === 'string' && payload.directoryPath.trim()
        ? payload.directoryPath.trim()
        : ''
    if (!directoryPath) {
      return { error: 'invalid_params', details: 'directoryPath is required' }
    }

    const stats = await fs.promises.stat(directoryPath)
    if (!stats.isDirectory()) {
      return { error: 'invalid_params', details: 'directoryPath must be a directory' }
    }

    const suggestedFileName =
      typeof payload?.suggestedFileName === 'string' && payload.suggestedFileName.trim()
        ? payload.suggestedFileName.trim()
        : 'documento.pdf'
    const fileName = `${sanitizePdfBaseName(suggestedFileName)}.pdf`
    const filePath = path.join(directoryPath, fileName)

    const buffer = Buffer.from(base64, 'base64')
    await fs.promises.writeFile(filePath, buffer)
    return { status: 'ok', filePath }
  } catch (error) {
    console.error('Failed to save PDF to directory:', error)
    return {
      error: 'save_failed',
      details: error instanceof Error ? error.message : 'No se pudo guardar el PDF.'
    }
  }
})

ipcMain.handle('pdf:save_pdf', async (_event, payload) => {
  try {
    const base64 = typeof payload?.base64 === 'string' ? payload.base64 : ''
    if (!base64) {
      return { error: 'invalid_params', details: 'base64 is required' }
    }

    const suggestedFileName =
      typeof payload?.suggestedFileName === 'string' && payload.suggestedFileName.trim()
        ? payload.suggestedFileName.trim()
        : 'documento.pdf'

    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Guardar PDF',
      defaultPath: suggestedFileName,
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    })

    if (canceled || !filePath) {
      return { status: 'canceled' }
    }

    const buffer = Buffer.from(base64, 'base64')
    await fs.promises.writeFile(filePath, buffer)
    return { status: 'ok', filePath }
  } catch (error) {
    console.error('Failed to save PDF:', error)
    return {
      error: 'save_failed',
      details: error instanceof Error ? error.message : 'No se pudo guardar el PDF.'
    }
  }
})

ipcMain.handle('pdf:open_pdf', async (_event, payload) => {
  try {
    const base64 = typeof payload?.base64 === 'string' ? payload.base64 : ''
    if (!base64) {
      return { error: 'invalid_params', details: 'base64 is required' }
    }

    const suggestedFileName =
      typeof payload?.suggestedFileName === 'string' && payload.suggestedFileName.trim()
        ? payload.suggestedFileName.trim()
        : 'documento.pdf'

    const baseName = sanitizePdfBaseName(suggestedFileName)
    const fileName = `${baseName}_${Date.now()}.pdf`
    const filePath = path.join(app.getPath('temp'), fileName)

    const buffer = Buffer.from(base64, 'base64')
    await fs.promises.writeFile(filePath, buffer)

    const openResult = await shell.openPath(filePath)
    if (openResult) {
      return { error: 'open_failed', details: openResult }
    }

    return { status: 'ok', filePath }
  } catch (error) {
    console.error('Failed to open PDF:', error)
    return {
      error: 'open_failed',
      details: error instanceof Error ? error.message : 'No se pudo abrir el PDF.'
    }
  }
})

ipcMain.handle('uploads:list_images', async () => {
  try {
    ensureUploadsDir()
    const entries = await fs.promises.readdir(UPLOADS_DIR, { withFileTypes: true })
    const files = await Promise.all(
      entries
        .filter(entry => entry.isFile())
        .filter(entry => Boolean(getUploadImageMimeType(entry.name)))
        .map(async entry => {
          const filePath = path.join(UPLOADS_DIR, entry.name)
          const mimeType = getUploadImageMimeType(entry.name) || 'image/jpeg'
          const [stats, buffer] = await Promise.all([
            fs.promises.stat(filePath),
            fs.promises.readFile(filePath)
          ])
          return {
            fileName: entry.name,
            filePath,
            fileUrl: pathToFileURL(filePath).href,
            dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
            modifiedTime: stats.mtimeMs,
            size: stats.size,
            processed: /^Procesada_(?:\d+_)?/i.test(entry.name)
          }
        })
    )

    files.sort((a, b) => b.modifiedTime - a.modifiedTime)
    return { files }
  } catch (error) {
    console.error('Failed to list upload images:', error)
    return {
      error: 'read_failed',
      details: error instanceof Error ? error.message : 'No se pudieron leer las imagenes.'
    }
  }
})

ipcMain.handle('uploads:delete_processed_images', async () => {
  try {
    ensureUploadsDir()
    const entries = await fs.promises.readdir(UPLOADS_DIR, { withFileTypes: true })
    const processedEntries = entries
      .filter(entry => entry.isFile())
      .filter(entry => Boolean(getUploadImageMimeType(entry.name)))
      .filter(entry => /^Procesada_(?:\d+_)?/i.test(entry.name))

    const deletedFiles = []
    for (const entry of processedEntries) {
      const filePath = path.join(UPLOADS_DIR, entry.name)
      await fs.promises.unlink(filePath)
      deletedFiles.push({ fileName: entry.name, filePath })
    }

    return { deleted: deletedFiles.length, files: deletedFiles }
  } catch (error) {
    console.error('Failed to delete processed upload images:', error)
    return {
      error: 'delete_failed',
      details: error instanceof Error ? error.message : 'No se pudieron eliminar las imagenes procesadas.'
    }
  }
})

registerPythonHandler('python:get_app_user', 'get_app_user', {
  mapPayload: payload => [payload.username]
})

registerPythonHandler('python:get_app_users', 'get_app_users', {
  mapPayload: payload => (payload.userType ? [payload.userType] : [])
})

registerPythonHandler('python:get_clientes', 'get_clientes')

registerPythonHandler('python:traer_incongruencias', 'traer_incongruencias')

registerPythonHandler('python:update_cliente', 'update_cliente', {
  mapPayload: payload => [
    payload.codCliente,
    payload.razonSocial,
    payload.domFiscal,
    payload.cuit
  ]
})

registerPythonHandler('python:modificar_cobros_impagos', 'modificar_cobros_impagos')

registerPythonHandler('python:resumen_remitos', 'resumen_remitos')

registerPythonHandler('python:traer_resumen_prestamos', 'traer_resumen_prestamos')

registerPythonHandler('python:traer_facturas_atrasadas', 'traer_facturas_atrasadas')

registerPythonHandler('python:traer_ignorar', 'traer_ignorar')

registerPythonHandler('python:traer_movimientos_cliente', 'traer_movimientos_cliente', {
  validate: payload => {
    if (payload.codCliente === undefined || payload.codCliente === null) {
      return {
        error: 'invalid_params',
        details: 'codCliente is required to traer_movimientos_cliente'
      }
    }
    return undefined
  },
  mapPayload: payload => [payload.codCliente, payload.subcodigo ?? '']
})

registerPythonHandler(
  'python:actualizar_infoextra_por_registro',
  'actualizar_infoextra_por_registro',
  {
    mapPayload: payload => [
      payload.numeroRemito,
      payload.prefijoRemito,
      payload.tipoComprobante,
      payload.nroOrden,
      payload.infoExtra
    ]
  }
)

registerPythonHandler('python:actualizar_nuevo_stock', 'actualizar_nuevo_stock', {
  mapPayload: payload => [
    payload.tipoComprobante,
    payload.prefijoRemito,
    payload.numeroRemito,
    payload.nroOrden,
    payload.nuevoStock
  ]
})

registerPythonHandler('python:update_user_permissions', 'update_user_permissions', {
  mapPayload: payload => [payload.userId, payload.permissions]
})

registerPythonHandler(
  'python:insertar_envases_en_hoja_de_ruta',
  'insertar_envases_en_hoja_de_ruta'
)

registerPythonHandler(
  'python:insertar_mensajes_lote_por_lote',
  'insertar_mensajes_lote_por_lote',
  {
    validate: payload => {
      if (payload.nroLote === undefined || payload.nroLote === null || payload.nroLote === '') {
        return {
          error: 'invalid_params',
          details: 'nroLote is required'
        }
      }
      const nroValue = Number(payload.nroLote)
      if (!Number.isInteger(nroValue)) {
        return {
          error: 'invalid_params',
          details: 'nroLote must be an integer'
        }
      }
      return undefined
    },
    mapPayload: payload => [Number(payload.nroLote)]
  }
)

registerPythonHandler(
  'python:ingresar_registro_hoja_de_ruta',
  'ingresar_registro_hoja_de_ruta',
  {
    validate: payload => {
      if (!payload?.motivo || !payload?.detalle || !payload?.recorrido || !payload?.fechaRecorrido) {
        return {
          error: 'invalid_params',
          details: 'motivo, detalle, recorrido and fechaRecorrido are required'
        }
      }
      return undefined
    },
    mapPayload: payload => [
      payload.motivo,
      payload.detalle,
      payload.recorrido,
      payload.fechaRecorrido
    ]
  }
)

registerPythonHandler('python:editar_registro_hdr', 'editar_registro_hdr', {
  validate: payload => {
    if (
      !payload?.motivo ||
      payload?.detalle === undefined ||
      payload?.nuevoDetalle === undefined ||
      !payload?.recorrido ||
      !payload?.fechasRecorrido
    ) {
      return {
        error: 'invalid_params',
        details: 'motivo, detalle, nuevoDetalle, recorrido and fechasRecorrido are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [
    payload.motivo,
    payload.detalle,
    payload.nuevoDetalle,
    payload.recorrido,
    payload.fechasRecorrido
  ]
})

registerPythonHandler('python:traer_hoja_de_ruta', 'traer_hoja_de_ruta')

registerPythonHandler('python:analyze_upload_image', 'analyze_upload_image', {
  validate: payload => {
    if (!payload?.filePath) {
      return { error: 'invalid_params', details: 'filePath is required to analyze an image' }
    }
    return undefined
  },
  mapPayload: payload => [payload.filePath]
})

registerPythonHandler('python:process_upload_image', 'process_upload_image', {
  validate: payload => {
    if (!payload?.filePath) {
      return { error: 'invalid_params', details: 'filePath is required to process an image' }
    }
    return undefined
  },
  mapPayload: payload => [payload.filePath, payload.allowDuplicate === true, payload.analysis]
})

registerPythonHandler('python:mark_upload_processed', 'mark_upload_processed', {
  validate: payload => {
    if (!payload?.filePath) {
      return { error: 'invalid_params', details: 'filePath is required to mark an image' }
    }
    return undefined
  },
  mapPayload: payload => [payload.filePath]
})

registerPythonHandler('python:list_transfer_table', 'list_transfer_table', {
  validate: payload => {
    if (!payload?.tableName) {
      return { error: 'invalid_params', details: 'tableName is required' }
    }
    return undefined
  },
  mapPayload: payload => [payload.tableName]
})

registerPythonHandler('python:delete_transfer_table_row', 'delete_transfer_table_row', {
  validate: payload => {
    if (!payload?.tableName || payload.rowId === undefined || payload.rowId === null) {
      return { error: 'invalid_params', details: 'tableName and rowId are required' }
    }
    return undefined
  },
  mapPayload: payload => [payload.tableName, payload.rowId]
})

registerPythonHandler('python:add_usuario_transferencia', 'add_usuario_transferencia', {
  validate: payload => {
    if (!payload || typeof payload !== 'object') {
      return { error: 'invalid_params', details: 'payload is required' }
    }
    return undefined
  },
  mapPayload: payload => [payload]
})

registerPythonHandler(
  'python:list_unidentified_transferencias',
  'list_unidentified_transferencias'
)

registerPythonHandler(
  'python:list_identified_transferencias',
  'list_identified_transferencias'
)

registerPythonHandler(
  'python:list_transfer_address_candidates',
  'list_transfer_address_candidates'
)

registerPythonHandler('python:list_transfer_ventas', 'list_transfer_ventas', {
  validate: payload => {
    if (payload?.codCliente === undefined || payload?.nroLugarEntrega === undefined) {
      return {
        error: 'invalid_params',
        details: 'codCliente and nroLugarEntrega are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [
    payload.codCliente,
    payload.nroLugarEntrega,
    payload.cvuCbu || '',
    Boolean(payload.includeAll)
  ]
})

registerPythonHandler('python:find_cobro_venta', 'find_cobro_venta', {
  validate: payload => {
    if (!payload?.tipoComprobante || payload.prefijo === undefined || payload.numero === undefined) {
      return {
        error: 'invalid_params',
        details: 'tipoComprobante, prefijo and numero are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [payload.tipoComprobante, payload.prefijo, payload.numero]
})

registerPythonHandler('python:search_cobro_ventas', 'search_cobro_ventas', {
  validate: payload => {
    if (!payload?.query || String(payload.query).trim().length < 2) {
      return { error: 'invalid_params', details: 'query must contain at least 2 characters' }
    }
    return undefined
  },
  mapPayload: payload => [payload.query]
})

registerPythonHandler('python:check_cobro_comprobante', 'check_cobro_comprobante', {
  validate: payload => {
    if (!payload?.tipoComprobante || payload.prefijo === undefined || payload.numero === undefined) {
      return {
        error: 'invalid_params',
        details: 'tipoComprobante, prefijo and numero are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [payload.tipoComprobante, payload.prefijo, payload.numero]
})

registerPythonHandler('python:apply_transfer_payment', 'apply_transfer_payment', {
  validate: payload => {
    const hasAssignments = Array.isArray(payload?.receiptAssignments) && payload.receiptAssignments.length > 0
    if (
      payload.transferAmount === undefined ||
      !Array.isArray(payload.selectedVentas) ||
      (!hasAssignments && (!payload?.receiptComprobante || !payload?.receiptClient))
    ) {
      return {
        error: 'invalid_params',
        details: 'receiptComprobante, receiptClient, transferAmount and selectedVentas are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [
    payload.receiptComprobante,
    payload.receiptClient,
    payload.transferAmount,
    payload.retenciones ?? 0,
    payload.selectedVentas,
    payload.transferId,
    payload.receiptAssignments || [],
    payload.receiptDate || ''
  ]
})

registerPythonHandler('python:create_retention_cobro', 'create_retention_cobro', {
  validate: payload => {
    if (
      !payload?.receiptComprobante ||
      !payload?.receiptClient ||
      payload.amount === undefined ||
      !Array.isArray(payload.selectedVentas) ||
      payload.selectedVentas.length === 0
    ) {
      return {
        error: 'invalid_params',
        details: 'receiptComprobante, receiptClient, amount and selectedVentas are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [
    payload.receiptComprobante,
    payload.receiptClient,
    payload.amount,
    payload.retenciones ?? 0,
    payload.selectedVentas,
    payload.receiptDate || ''
  ]
})

registerPythonHandler('python:assign_transferencia_account', 'assign_transferencia_account', {
  validate: payload => {
    if (!payload?.cvuCbu || payload.codCliente === undefined || payload.nroLugarEntrega === undefined) {
      return {
        error: 'invalid_params',
        details: 'cvuCbu, codCliente and nroLugarEntrega are required'
      }
    }
    return undefined
  },
  mapPayload: payload => [payload.cvuCbu, payload.codCliente, payload.nroLugarEntrega]
})

const SPECIAL_FACULTAD_PDF_FLAG = '--generate-facultad-special-pdfs'

const getSpecialFacultadPdfOutputDirectory = () => {
  const flagIndex = process.argv.indexOf(SPECIAL_FACULTAD_PDF_FLAG)
  const requestedDirectory = process.argv[flagIndex + 1]
  if (requestedDirectory && !requestedDirectory.startsWith('--')) {
    return path.resolve(requestedDirectory)
  }
  return path.resolve(__dirname, 'outputs', 'facultad-especial-2026-10-15')
}

const generateSpecialFacultadPdfs = async () => {
  const invoices = fetchFacultadLedgerFacturas()
  if (!invoices.length) {
    throw new Error('No hay facturas autorizadas en el registro especial de Facultad.')
  }

  const outputDirectory = getSpecialFacultadPdfOutputDirectory()
  await fs.promises.mkdir(outputDirectory, { recursive: true })
  const filePaths = []

  for (const invoice of invoices) {
    const buffer = await printFacultadHtmlToPdfBuffer(buildFacultadFacturasHtml({ invoices: [invoice] }))
    const fileName = `${sanitizePdfBaseName(formatFacultadInvoiceFileBaseName(invoice))}.pdf`
    const filePath = path.join(outputDirectory, fileName)
    await fs.promises.writeFile(filePath, buffer)
    filePaths.push(filePath)
  }

  const indexBuffer = await printFacultadHtmlToPdfBuffer(
    buildFacultadFacturasHtml({ invoices, includeIndex: true, includeInvoices: false })
  )
  const indexFilePath = path.join(outputDirectory, 'LISTADO_FACTURAS_FACULTAD.pdf')
  await fs.promises.writeFile(indexFilePath, indexBuffer)

  return { outputDirectory, filePaths, indexFilePath }
}

app.whenReady().then(async () => {
  if (process.argv.includes(SPECIAL_FACULTAD_PDF_FLAG)) {
    try {
      console.log(JSON.stringify(await generateSpecialFacultadPdfs(), null, 2))
    } catch (error) {
      console.error(error instanceof Error ? error.stack : String(error))
      process.exitCode = 1
    } finally {
      app.quit()
    }
    return
  }

  try {
    getPythonBridge()
  } catch (error) {
    console.error('Failed to start python bridge:', error)
  }

  await createWindow()
})

app.on('window-all-closed', () => {
  if (process.argv.includes(SPECIAL_FACULTAD_PDF_FLAG)) {
    return
  }

  if (process.platform !== 'darwin') {
    pythonBridge?.dispose()
    app.quit()
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow().catch(error => {
      console.error('Failed to recreate window on activate:', error)
    })
  }
})

app.on('before-quit', () => {
  pythonBridge?.dispose()
})
