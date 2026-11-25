const test = require('node:test')
const assert = require('node:assert/strict')
const { ArcaApiProvider } = require('../scripts/arca/arca-api-provider')

function invoice({
  email = 'cliente@example.com',
  tipoFacturacion = 3,
  calle = 'San Martin',
  numeropuerta = 123,
  items
} = {}) {
  return {
    venta: {
      tipo_comprobante: 'FB', prefijo: 7, numero: null,
      fecha_operacion: '2026-11-16T00:00:00', fecha_vencimiento: '2026-11-10T00:00:00',
      cod_cliente: 1, nro_lugar_entrega: 1, cod_categoria: 'C', tipo_facturacion: tipoFacturacion
    },
    cliente: { cod_cliente: 1, razon_social: 'Cliente de prueba', cuit: '20123456789', cod_categoria: 'C' },
    categoriaIva: { cod_categoria: 'C', categoria: 'Consumidor Final', tipofactura: 'B' },
    lugarEntrega: { email, calle, numeropuerta },
    items: items || [
      { cod_item: 1, cantidad: 2, precio: 9500, importe: 19000, tasa_iva: 21, denominacion: 'CONTENIDO X 20L' },
      { cod_item: 22, cantidad: 1, precio: 38000, importe: 38000, tasa_iva: 21, denominacion: 'NOMBRE LEGACY' }
    ]
  }
}

test('production F7 invoice sends to the delivery-point email and uses billing descriptions', () => {
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: '20123456789', ptoVta: 7, concepto: 2 })
  const preview = provider.buildAuthorizationPreview(invoice())

  assert.equal(preview.payload.email, 'cliente@example.com')
  assert.deepEqual(preview.payload.items.map(item => item.descripcion), [
    'BIDON 20L',
    'ABONO - NOVIEMBRE 2026 - San Martin 123'
  ])
})

test('the address goes on only one line, prioritizing abono, then alquiler, then bidon', () => {
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: '20123456789', ptoVta: 7 })
  const preview = provider.buildAuthorizationPreview(invoice({
    items: [
      { cod_item: 1, cantidad: 2, precio: 9500, importe: 19000, tasa_iva: 21 },
      { cod_item: 8, tipo_item: 'Q', cantidad: 1, precio: 1000, importe: 1000, tasa_iva: 21 }
    ]
  }))

  assert.deepEqual(preview.payload.items.map(item => item.descripcion), [
    'BIDON 20L',
    'ALQUILER - NOVIEMBRE 2026 - San Martin 123'
  ])
})

test('shared customer billing omits delivery address from every item', () => {
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: '20123456789', ptoVta: 7 })
  const preview = provider.buildAuthorizationPreview(invoice({ tipoFacturacion: 1 }))

  assert.deepEqual(preview.payload.items.map(item => item.descripcion), ['BIDON 20L', 'ABONO - NOVIEMBRE 2026'])
})

test('blank or invalid delivery-point email never blocks F7/F8 billing', () => {
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: '20123456789', ptoVta: 8 })
  assert.equal('email' in provider.buildAuthorizationPreview(invoice({ email: '   ' })).payload, false)

  const invalid = provider.buildAuthorizationPreview(invoice({ email: 'no-es-un-email' }))
  assert.equal('email' in invalid.payload, false)
  assert.ok(invalid.warnings.some(warning => warning.includes('LugarEntrega.email no tiene un formato valido')))
})

test('non-F7/F8 invoices do not opt into automatic email delivery', () => {
  const provider = new ArcaApiProvider({ environment: 'produccion', representada: '20123456789', ptoVta: 6 })
  assert.equal('email' in provider.buildAuthorizationPreview(invoice()).payload, false)
})
