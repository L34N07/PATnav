const test = require('node:test')
const assert = require('node:assert/strict')
const { FacultadBillingService } = require('../scripts/arca/facultad-billing-service')

function remito(overrides = {}) {
  return {
    cod_cliente: 1130, nro_lugar_entrega: 3, razon_social: 'UNIVERSIDAD NACIONAL DE TUCUMAN',
    calle: 'San Martín', numeropuerta: 100, observ_domicilio: 'Secretaría', tipofactura: 'B',
    prefijo: 2, numero: 1001, fecha_remito: '2026-06-10', contenidos_20: 20,
    contenidos_10: 0, facturas_existentes: 0, ...overrides
  }
}

function harness(rows = []) {
  const queries = []
  const sql = { queryJson(query) { queries.push(query); return rows } }
  return { service: new FacultadBillingService(sql), queries }
}

const settings = { periodoDesde: '2026-06', periodoHasta: '2026-08', precio20: 8500, minimoFactura: 150000, topeFactura: 320000 }

test('includes the complete first and last months and checks existing invoices throughout the range', () => {
  const h = harness([remito(), remito({ numero: 1002, fecha_remito: '2026-08-31', contenidos_20: 30 })])
  const result = h.service.buildPreview(settings)
  assert.match(h.queries[0], /m.fecha_remito\) >= '2026-06-01'/)
  assert.match(h.queries[0], /m.fecha_remito\) < '2026-09-01'/)
  assert.match(h.queries[0], /fecha_vencimiento\) >= '2026-06-01'/)
  assert.match(h.queries[0], /fecha_vencimiento\) < '2026-09-01'/)
  assert.equal(result.periodoDesde, '2026-06')
  assert.equal(result.periodoHasta, '2026-08')
  assert.equal(result.candidatos.length, 1)
  const point = result.candidatos[0]
  assert.equal(point.remitosCantidad, 2)
  assert.equal(point.contenidos20, 50)
  assert.equal(point.total, 425000)
  assert.equal(point.domicilio, 'San Martín 100')
  assert.equal(point.observacionesDomicilio, 'Secretaría')
  assert.ok(point.divisiones.every(part => /JUNIO DE 2026 A AGOSTO DE 2026/.test(part.periodoDetalle)))
  assert.ok(point.divisiones.every(part => !/QUINCENA|TERCIO/.test(part.periodoDetalle)))
})

test('June to June includes one complete month and legacy single-period requests still work', () => {
  for (const dates of [{ periodoDesde: '2026-06', periodoHasta: '2026-06' }, { periodo: '2026-06' }]) {
    const h = harness([remito()])
    const result = h.service.buildPreview(dates)
    assert.match(h.queries[0], /m.fecha_remito\) >= '2026-06-01'/)
    assert.match(h.queries[0], /m.fecha_remito\) < '2026-07-01'/)
    assert.equal(result.periodoDesde, result.periodoHasta)
    assert.equal(result.minimoFactura, 150000)
  }
})

test('handles year changes and leap-year February', () => {
  for (const [from, to, next] of [['2026-12', '2027-02', '2027-03-01'], ['2028-02', '2028-02', '2028-03-01']]) {
    const h = harness()
    h.service.buildPreview({ ...settings, periodoDesde: from, periodoHasta: to })
    assert.ok(h.queries[0].includes(`m.fecha_remito) < '${next}'`))
  }
})

test('rejects reversed ranges, invalid months, and invalid money before querying the database', () => {
  const h = harness()
  for (const changes of [
    { periodoDesde: '2026-09' }, { periodoDesde: '2026-00' }, { periodoHasta: '2026-13' },
    { periodoHasta: '' }, { periodoDesde: 'bad' }, { periodoDesde: "2026-06'; DROP TABLE dbo.Ventas;--" },
    { minimoFactura: -1 }, { minimoFactura: 'no' }, { minimoFactura: Infinity },
    { precio20: 0 }, { precio20: 0.001 }, { topeFactura: 0 }, { topeFactura: 5000 }
  ]) assert.throws(() => h.service.buildPreview({ ...settings, ...changes }))
  assert.equal(h.queries.length, 0)
})

test('applies the chosen minimum to the combined total per point, strictly above the threshold', () => {
  const h = harness([
    remito({ contenidos_20: 10 }),
    remito({ numero: 1002, fecha_remito: '2026-08-02', contenidos_20: 10 }),
    remito({ nro_lugar_entrega: 15, numero: 1003, contenidos_20: 20 }),
    remito({ cod_cliente: 2604, nro_lugar_entrega: 3, numero: 1004, contenidos_20: 5 })
  ])
  const equal = h.service.buildPreview({ ...settings, minimoFactura: 170000 })
  assert.equal(equal.resumen.listos, 0)
  assert.equal(equal.resumen.omitidosPorMinimo, 3)
  assert.equal(equal.resumen.total, 0)
  assert.equal(equal.candidatos.length, 3, 'omitted points remain available for inspection')
  assert.ok(equal.candidatos.every(point => point.estado === 'omitido' && point.divisiones.length === 0))
  const lower = h.service.buildPreview({ ...settings, minimoFactura: 169999.99 })
  assert.equal(lower.resumen.listos, 2)
  assert.equal(lower.resumen.total, 340000)
  assert.equal(lower.resumen.omitidosPorMinimo, 1)
  assert.equal(lower.candidatos[0].remitosCantidad, 2)
  const noMinimum = h.service.buildPreview({ ...settings, minimoFactura: 0 })
  assert.equal(noMinimum.minimoFactura, 0)
  assert.equal(noMinimum.resumen.listos, 3)
})

test('changing the price recalculates eligibility and the number of proposed invoices', () => {
  const h = harness([remito({ contenidos_20: 10 }), remito({ numero: 1002, contenidos_20: 10 })])
  const low = h.service.buildPreview({ ...settings, precio20: 7500 })
  assert.equal(low.candidatos[0].estado, 'omitido')
  const high = h.service.buildPreview({ ...settings, precio20: 20000 })
  assert.equal(high.candidatos[0].estado, 'listo')
  assert.equal(high.resumen.total, 400000)
  assert.equal(high.resumen.comprobantesDivididos, 2)
})

test('groups whole remitos under the cap without assigning any remito to multiple invoices', () => {
  const h = harness([remito({ contenidos_20: 30 }), remito({ numero: 1002, contenidos_20: 30 }), remito({ numero: 1003, contenidos_20: 30 })])
  const result = h.service.buildPreview(settings)
  const point = result.candidatos[0]
  assert.deepEqual(point.divisiones.map(part => part.cantidad), [30, 30, 30])
  assert.equal(point.divisiones.reduce((sum, part) => sum + part.total, 0), point.total)
  assert.ok(point.divisiones.every(part => part.total <= 320000))
  for (const source of point.remitos) {
    const allocated = point.divisiones.flatMap(part => part.remitos).filter(r => r.prefijo === source.prefijo && r.numero === source.numero)
    assert.equal(allocated.length, 1, 'a source remito must belong to exactly one invoice')
    assert.equal(allocated[0].contenidos20, source.contenidos20)
  }
  assert.equal(result.resumen.comprobantesDivididos, 3)
})

test('respects exact decimal-price caps without dropping a bidon due to floating-point division', () => {
  const h = harness([30, 30, 30, 10].map((quantity, index) => remito({ numero: 1001 + index, contenidos_20: quantity })))
  const result = h.service.buildPreview({ ...settings, precio20: 0.29, minimoFactura: 0, topeFactura: 8.7 })
  assert.deepEqual(result.candidatos[0].divisiones.map(part => part.cantidad), [30, 30, 30, 10])
  assert.equal(result.resumen.total, 29)
  assert.ok(result.candidatos[0].divisiones.every(part => part.total <= 8.7))
})

test('review points stay visible with reasons but contribute no invoices or amount to ready totals', () => {
  const h = harness([
    remito(),
    remito({ nro_lugar_entrega: 15, numero: 1002, facturas_existentes: 1 }),
    remito({ nro_lugar_entrega: 51, numero: 1003, contenidos_10: 5 }),
    remito({ cod_cliente: 2604, numero: 1004, tipofactura: 'A' }),
    remito({ nro_lugar_entrega: 55, numero: 1005, contenidos_20: 1, contenidos_10: 1 })
  ])
  const result = h.service.buildPreview(settings)
  assert.equal(result.resumen.puntosConRR, 5)
  assert.equal(result.resumen.listos, 1)
  assert.equal(result.resumen.revisar, 3)
  assert.equal(result.resumen.omitidosPorMinimo, 1)
  assert.equal(result.resumen.total, 170000)
  assert.equal(result.resumen.comprobantesDivididos, 1)
  assert.match(result.candidatos.find(p => p.punto === 15).warnings.join(), /factura activa.*rango/)
  assert.match(result.candidatos.find(p => p.punto === 51).warnings.join(), /x10/)
  assert.match(result.candidatos.find(p => p.cliente === 2604).warnings.join(), /Categoria IVA/)
  assert.equal(result.candidatos.find(p => p.punto === 55).warnings.length, 2)
})

test('returns a complete empty preview when no remitos are found', () => {
  const h = harness()
  const result = h.service.buildPreview(settings)
  assert.deepEqual(result.candidatos, [])
  assert.ok(Object.values(result.resumen).every(value => value === 0))
})


test('reuses available invoice capacity while keeping every remito whole', () => {
  const quantities = [18, 9, 16, 17, 17, 9, 9, 3]
  const h = harness(quantities.map((quantity, index) => remito({ numero: 1001 + index, contenidos_20: quantity })))
  const result = h.service.buildPreview(settings)
  const parts = result.candidatos[0].divisiones
  assert.deepEqual(parts.map(part => part.cantidad), [36, 36, 26])
  assert.equal(result.resumen.total, 833000)
  const allocated = parts.flatMap(part => part.remitos)
  assert.equal(new Set(allocated.map(r => `${r.prefijo}/${r.numero}`)).size, quantities.length)
  for (const [index, quantity] of quantities.entries()) {
    const matches = allocated.filter(r => r.numero === 1001 + index)
    assert.equal(matches.length, 1)
    assert.equal(matches[0].contenidos20, quantity)
  }
})

test('a remito larger than the cap requires review and is never split', () => {
  const h = harness([remito({ contenidos_20: 50 }), remito({ nro_lugar_entrega: 15, numero: 1002, contenidos_20: 20 })])
  const result = h.service.buildPreview(settings)
  const oversized = result.candidatos.find(point => point.punto === 3)
  assert.equal(oversized.estado, 'revisar')
  assert.deepEqual(oversized.divisiones, [])
  assert.match(oversized.warnings.join(), /RR 2-1001.*tope.*no se dividen/)
  assert.equal(result.resumen.listos, 1)
  assert.equal(result.resumen.total, 170000)
})
