const fs = require('fs')
const path = require('path')

// The special Facultad billing flow keeps its own ledger so its PDFs never
// accidentally include invoices from the regular Facultad batch.
const LEDGER_PATH = path.resolve(__dirname, '../../records/facultad-special-billing-ledger.csv')

function parseCsvLine(line) {
  const fields = []
  let value = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (char === ';' && !quoted) {
      fields.push(value)
      value = ''
    } else {
      value += char
    }
  }
  fields.push(value)
  return fields
}

function readLedger() {
  if (!fs.existsSync(LEDGER_PATH)) {
    throw new Error('No se encontro el registro de facturacion de Facultad.')
  }
  const [headerLine, ...lines] = fs.readFileSync(LEDGER_PATH, 'utf8').split(/\r?\n/).filter(Boolean)
  const headers = parseCsvLine(headerLine)
  const seen = new Set()
  return lines
    .map(line => {
      const fields = parseCsvLine(line)
      return Object.fromEntries(headers.map((header, index) => [header, fields[index] ?? '']))
    })
    .filter(row => row.estado === 'AUTORIZADA' && row.tipo === 'FB' && Number(row.prefijo) === 7)
    .filter(row => {
      const key = `${row.tipo}/${row.prefijo}/${row.numero}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

function monthLabel(periodos) {
  const parsed = String(periodos || '')
    .split(',')
    .map(value => value.trim())
    .filter(value => /^\d{4}-\d{2}$/.test(value))
    .map(value => ({ year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)) }))

  if (!parsed.length) return 'ALQUILER'
  const names = parsed.map(({ year, month }) => new Intl.DateTimeFormat('es-AR', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month - 1, 1)))
    .toUpperCase())
  const years = [...new Set(parsed.map(({ year }) => year))]
  const joined = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} Y ${names[1]}` : `${names.slice(0, -1).join(', ')} Y ${names.at(-1)}`
  return `ALQUILER - ${joined} ${years.length === 1 ? years[0] : ''}`.trim()
}

class FacultadPdfService {
  constructor(sql) {
    this.sql = sql
  }

  listLedgerInvoices() {
    const ledger = readLedger()
    if (!ledger.length) return []
    const numbers = ledger.map(row => Number(row.numero)).filter(Number.isInteger)
    const rows = this.sql.queryJson(`
SET NOCOUNT ON;
SELECT
  LTRIM(RTRIM(v.tipo_comprobante)) AS tipo_comprobante,
  CAST(v.prefijo AS int) AS prefijo,
  CAST(v.numero AS int) AS numero,
  CONVERT(varchar(10),v.fecha_operacion,23) AS fecha_operacion,
  CAST(v.cod_cliente AS int) AS cod_cliente,
  CAST(v.nro_lugar_entrega AS int) AS nro_lugar_entrega,
  CONVERT(varchar(max),v.remitos_facturados) AS remitos_facturados,
  NULLIF(LTRIM(RTRIM(v.cae)),'') AS cae,
  CONVERT(varchar(10),v.fecha_vencimiento_cae,23) AS fecha_vencimiento_cae,
  NULLIF(LTRIM(RTRIM(c.razon_social)),'') AS razon_social,
  NULLIF(LTRIM(RTRIM(c.dom_fiscal1)),'') AS dom_fiscal1,
  CAST(c.cuit AS varchar(20)) AS cuit,
  NULLIF(LTRIM(RTRIM(ci.categoria)),'') AS categoria,
  CAST(vi.orden AS int) AS orden,
  CAST(vi.cod_item AS int) AS cod_item,
  CAST(vi.cantidad AS decimal(18,2)) AS cantidad,
  CAST(vi.precio AS decimal(18,2)) AS precio,
  CAST(vi.importe AS decimal(18,2)) AS importe,
  LTRIM(RTRIM(COALESCE(NULLIF(i.denominacion, ''), NULLIF(i.denom_corto, ''), CONCAT('Item ', vi.cod_item)))) AS denominacion
FROM dbo.Ventas v
INNER JOIN dbo.VentasItems vi ON vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero
LEFT JOIN dbo.Item i ON i.cod_item=vi.cod_item
LEFT JOIN dbo.Cliente c ON c.cod_cliente=v.cod_cliente
LEFT JOIN dbo.CategoriaIva ci ON ci.cod_categoria=c.cod_categoria
WHERE LTRIM(RTRIM(v.tipo_comprobante))='FB' AND v.prefijo=7 AND v.numero IN (${numbers.join(',')})
ORDER BY v.numero,vi.orden
FOR JSON PATH;
`) || []

    const grouped = new Map()
    for (const row of rows) {
      const key = Number(row.numero)
      if (!grouped.has(key)) {
        grouped.set(key, { ...row, items: [] })
      }
      grouped.get(key).items.push({
        orden: Number(row.orden),
        cod_item: Number(row.cod_item),
        cantidad: Number(row.cantidad),
        precio: Number(row.precio),
        importe: Number(row.importe),
        denominacion: row.denominacion
      })
    }

    const missing = ledger.filter(entry => !grouped.has(Number(entry.numero)))
    if (missing.length) {
      throw new Error(`Faltan en NAVIERA ${missing.length} factura(s) registradas en el CSV.`)
    }

    return ledger.map(entry => {
      const invoice = grouped.get(Number(entry.numero))
      return {
        ...invoice,
        periodo_facturado: entry.periodos,
        items: [
          ...invoice.items,
          {
            orden: invoice.items.length + 1,
            cod_item: null,
            cantidad: 1,
            precio: 0,
            importe: 0,
            denominacion: monthLabel(entry.periodos)
          }
        ]
      }
    })
  }
}

module.exports = { FacultadPdfService }
