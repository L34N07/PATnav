const FACULTAD_CUSTOMERS = Object.freeze([1130, 2604])
const DEFAULT_CONTENT_20_PRICE = 7500
const DEFAULT_MAX_TOTAL = 320000
const MINIMUM_TOTAL = 150000

function sqlString(value) {
  return String(value ?? '').replace(/'/g, "''")
}

function forJson(query) {
  return `
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
${query}
`
}

function periodFromMonth(value) {
  const raw = String(value || '').trim()
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(raw) || Number(raw.slice(0, 4)) < 1) {
    throw new Error('Periodo debe ser un mes valido con formato YYYY-MM.')
  }
  const date = new Date(`${raw}-01T00:00:00Z`)
  const next = new Date(date)
  next.setUTCMonth(next.getUTCMonth() + 1)
  if (next.getUTCFullYear() > 9999) throw new Error('El periodo excede el rango de fechas permitido.')
  return {
    yyyymm: raw.replace('-', ''),
    firstDate: raw + '-01',
    nextDate: next.toISOString().slice(0, 10)
  }
}

function positiveMoney(value, field, fallback, allowZero = false) {
  const raw = value === undefined || value === null || value === '' ? fallback : value
  const number = Number(raw)
  const rounded = Math.round((number + Number.EPSILON) * 100) / 100
  if (!Number.isFinite(number) || !Number.isFinite(rounded) || number < 0 || (allowZero ? rounded < 0 : rounded <= 0)) {
    throw new Error(`${field} debe ser ${allowZero ? 'un importe mayor o igual a cero' : 'un importe positivo'}.`)
  }
  return rounded
}

function buildRemitosFacturados(remitos) {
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

function periodLabel(index, count, periodFrom, periodTo) {
  const formatter = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const from = formatter.format(new Date(`${periodFrom}T00:00:00Z`)).toUpperCase()
  const to = formatter.format(new Date(`${periodTo}T00:00:00Z`)).toUpperCase()
  const suffix = periodFrom === periodTo ? from : `${from} A ${to}`
  if (count === 1) return `ALQUILER - ${suffix}`
  return `ALQUILER - PARTE ${index} DE ${count} - ${suffix}`
}

function splitRemitos(remitos, price, maxTotal, periodFrom, periodTo) {
  const maxQuantity = Math.floor(Math.round(maxTotal * 100) / Math.round(price * 100))
  if (maxQuantity < 1) throw new Error('El tope por factura es menor al precio de un bidon.')
  const documents = []
  for (const remito of remitos) {
    if (remito.contenidos20 <= 0) continue
    if (remito.contenidos20 > maxQuantity) {
      throw new Error(`El remito RR ${remito.prefijo}-${remito.numero} supera el tope por factura. Ajuste el tope; los remitos no se dividen.`)
    }
    let document = documents.find(part => part.cantidad + remito.contenidos20 <= maxQuantity)
    if (!document) {
      document = { cantidad: 0, total: 0, remitos: [] }
      documents.push(document)
    }
    document.remitos.push({ ...remito })
    document.cantidad += remito.contenidos20
    document.total = Math.round(document.cantidad * price * 100) / 100
  }

  return documents.map((document, index) => ({
    ...document,
    orden: index + 1,
    totalDocumentos: documents.length,
    periodoDetalle: periodLabel(index + 1, documents.length, periodFrom, periodTo),
    remitosFacturados: buildRemitosFacturados(document.remitos)
  }))
}

class FacultadBillingService {
  constructor(sql) {
    this.sql = sql
  }

  buildPreview({ periodo, periodoDesde, periodoHasta, precio20, topeFactura, minimoFactura }) {
    const start = periodFromMonth(periodoDesde ?? periodo)
    const end = periodFromMonth(periodoHasta ?? periodoDesde ?? periodo)
    if (start.firstDate > end.firstDate) throw new Error('El periodo desde debe ser anterior o igual al periodo hasta.')
    const range = { firstDate: start.firstDate, nextDate: end.nextDate }
    const price = positiveMoney(precio20, 'Precio x20', DEFAULT_CONTENT_20_PRICE)
    const maxTotal = positiveMoney(topeFactura, 'Tope por factura', DEFAULT_MAX_TOTAL)
    const minimum = positiveMoney(minimoFactura, 'Minimo por punto', MINIMUM_TOTAL, true)
    if (maxTotal < price) throw new Error('El tope por factura es menor al precio de un bidon.')
    const rows = this.sql.queryJson(forJson(`
WITH rr AS (
  SELECT
    m.cod_cliente,
    m.nro_lugar_entrega,
    m.prefijo_remito,
    m.numero_remito,
    CONVERT(varchar(10), m.fecha_remito, 23) AS fecha_remito,
    SUM(CASE WHEN mi.cod_item = 1 THEN COALESCE(mi.cantidad, 0) ELSE 0 END) AS contenidos_20,
    SUM(CASE WHEN mi.cod_item = 2 THEN COALESCE(mi.cantidad, 0) ELSE 0 END) AS contenidos_10
  FROM dbo.MovFisicos AS m
  INNER JOIN dbo.MovFisicosItems AS mi
    ON mi.tipo_comprobante = m.tipo_comprobante
   AND mi.prefijo_remito = m.prefijo_remito
   AND mi.numero_remito = m.numero_remito
  WHERE m.cod_cliente IN (${FACULTAD_CUSTOMERS.join(',')})
    AND LTRIM(RTRIM(m.tipo_comprobante)) = 'RR'
    AND CONVERT(date, m.fecha_remito) >= '${sqlString(range.firstDate)}'
    AND CONVERT(date, m.fecha_remito) < '${sqlString(range.nextDate)}'
  GROUP BY m.cod_cliente, m.nro_lugar_entrega, m.prefijo_remito, m.numero_remito, m.fecha_remito
), existing AS (
  SELECT cod_cliente, nro_lugar_entrega, COUNT_BIG(*) AS facturas_existentes
  FROM dbo.Ventas
  WHERE cod_cliente IN (${FACULTAD_CUSTOMERS.join(',')})
    AND LTRIM(RTRIM(tipo_comprobante)) IN ('FA', 'FB')
    AND COALESCE(Mcampo_control, '') <> 'N'
    AND CONVERT(date, fecha_vencimiento) >= '${sqlString(range.firstDate)}'
    AND CONVERT(date, fecha_vencimiento) < '${sqlString(range.nextDate)}'
  GROUP BY cod_cliente, nro_lugar_entrega
)
SELECT
  CAST(rr.cod_cliente AS int) AS cod_cliente,
  CAST(rr.nro_lugar_entrega AS int) AS nro_lugar_entrega,
  CAST(rr.prefijo_remito AS int) AS prefijo,
  CAST(rr.numero_remito AS int) AS numero,
  rr.fecha_remito,
  CAST(rr.contenidos_20 AS decimal(18, 2)) AS contenidos_20,
  CAST(rr.contenidos_10 AS decimal(18, 2)) AS contenidos_10,
  NULLIF(LTRIM(RTRIM(c.razon_social)), '') AS razon_social,
  NULLIF(LTRIM(RTRIM(le.observ_domicilio)), '') AS observ_domicilio,
  NULLIF(LTRIM(RTRIM(ca.nombre)), '') AS calle,
  le.numeropuerta,
  NULLIF(LTRIM(RTRIM(ci.tipofactura)), '') AS tipofactura,
  COALESCE(existing.facturas_existentes, 0) AS facturas_existentes
FROM rr
INNER JOIN dbo.Cliente AS c ON c.cod_cliente = rr.cod_cliente
LEFT JOIN dbo.LugarEntrega AS le ON le.cod_cliente = rr.cod_cliente AND le.nro_lugar_entrega = rr.nro_lugar_entrega
LEFT JOIN dbo.Calle AS ca ON ca.cod_municipio = le.cod_municipio AND ca.cod_calle = le.cod_calle
LEFT JOIN dbo.CategoriaIva AS ci ON ci.cod_categoria = c.cod_categoria
LEFT JOIN existing ON existing.cod_cliente = rr.cod_cliente AND existing.nro_lugar_entrega = rr.nro_lugar_entrega
WHERE rr.contenidos_20 > 0 OR rr.contenidos_10 > 0
ORDER BY rr.cod_cliente, rr.nro_lugar_entrega, rr.fecha_remito, rr.prefijo_remito, rr.numero_remito
FOR JSON PATH, INCLUDE_NULL_VALUES;
`)) || []

    const points = new Map()
    for (const row of rows) {
      const key = `${row.cod_cliente}/${row.nro_lugar_entrega}`
      if (!points.has(key)) {
        points.set(key, {
          cliente: Number(row.cod_cliente),
          punto: Number(row.nro_lugar_entrega),
          razonSocial: row.razon_social || '-',
          domicilio: [row.calle, row.numeropuerta].filter(Boolean).join(' '),
          observacionesDomicilio: row.observ_domicilio || '',
          tipoFactura: String(row.tipofactura || '').trim().toUpperCase(),
          facturasExistentes: Number(row.facturas_existentes || 0),
          remitos: [],
          contenidos20: 0,
          contenidos10: 0
        })
      }
      const point = points.get(key)
      point.contenidos20 += Number(row.contenidos_20 || 0)
      point.contenidos10 += Number(row.contenidos_10 || 0)
      point.remitos.push({
        prefijo: Number(row.prefijo),
        numero: Number(row.numero),
        fecha: row.fecha_remito,
        contenidos20: Number(row.contenidos_20 || 0)
      })
    }

    const allPoints = [...points.values()].map(point => {
      const total = Math.round((point.contenidos20 * price + Number.EPSILON) * 100) / 100
      const warnings = []
      if (point.contenidos10 > 0) warnings.push('Tiene contenidos x10: Facultad hoy solo contempla x20.')
      if (point.tipoFactura !== 'B') warnings.push(`Categoria IVA ${point.tipoFactura || 'sin tipo'}: se esperaba FB.`)
      if (point.facturasExistentes > 0) warnings.push('Ya existe una factura activa para este punto dentro del rango seleccionado.')
      const oversized = point.remitos.filter(remito => remito.contenidos20 * price > maxTotal)
      for (const remito of oversized) warnings.push(`El remito RR ${remito.prefijo}-${remito.numero} supera el tope por factura. Ajuste el tope; los remitos no se dividen.`)
      const requiereRevision = warnings.length > 0
      const superaMinimo = total > minimum
      if (!superaMinimo) warnings.push(`No supera el minimo de $${minimum.toLocaleString('es-AR')}.`)
      const divisiones = superaMinimo && !oversized.length ? splitRemitos(point.remitos, price, maxTotal, start.firstDate, end.firstDate) : []
      return {
        ...point,
        total,
        remitosCantidad: point.remitos.length,
        superaMinimo,
        tipo: point.tipoFactura === 'B' ? 'FB' : 'REVISAR',
        prefijoPrevisto: point.tipoFactura === 'B' ? 7 : null,
        estado: !superaMinimo ? 'omitido' : requiereRevision ? 'revisar' : 'listo',
        warnings,
        divisiones
      }
    })

    const candidates = allPoints.filter(point => point.superaMinimo)
    const ready = candidates.filter(point => point.estado === 'listo')
    return {
      modo: 'PREVIEW',
      periodo: range.firstDate,
      periodoDesde: start.firstDate.slice(0, 7),
      periodoHasta: end.firstDate.slice(0, 7),
      precio20: price,
      topeFactura: maxTotal,
      minimoFactura: minimum,
      clientesPermitidos: FACULTAD_CUSTOMERS,
      resumen: {
        puntosConRR: allPoints.length,
        candidatos: candidates.length,
        listos: ready.length,
        revisar: candidates.length - ready.length,
        omitidosPorMinimo: allPoints.length - candidates.length,
        comprobantesDivididos: ready.reduce((sum, point) => sum + point.divisiones.length, 0),
        total: Math.round(ready.reduce((sum, point) => sum + point.total, 0) * 100) / 100
      },
      candidatos: allPoints
    }
  }
}

module.exports = {
  FacultadBillingService,
  FACULTAD_CUSTOMERS,
  DEFAULT_CONTENT_20_PRICE,
  DEFAULT_MAX_TOTAL,
  MINIMUM_TOTAL,
  splitRemitos
}
