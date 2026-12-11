/* One-time A4 imposition for the approved June/July batch. The app's normal
 * one-invoice layout is reused; its defaults remain unchanged.
 */
const fs = require('fs')
const path = require('path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const ROOT = path.resolve(__dirname, '../..')
const DIRECTORY = path.join(ROOT, 'outputs/facultad-junio-julio-2026')
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char])

function originalRenderer() {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8')
  const start = main.indexOf("const FACULTAD_TIPO_COMPROBANTE = 'FB'")
  const end = main.indexOf('const printFacultadHtmlToPdfBuffer =', start)
  assert.ok(start > 0 && end > start, 'No se encontro la plantilla de Facultad.')
  const context = { fs, escapeHtml, resolveBundledResourcePath: (...segments) => path.join(ROOT, ...segments) }
  vm.runInNewContext(main.slice(start, end) + '\nglobalThis.render = buildFacultadFacturasHtml;', context)
  return context.render
}

function renderTwoPerA4(invoices, { draft = false } = {}) {
  const render = originalRenderer()
  const base = render({ invoices, includeIndex: false })
  const invoiceMarkup = [...base.matchAll(/<section class="invoice-page">[\s\S]*?<\/section>/g)].map(match => match[0])
  assert.equal(invoiceMarkup.length, invoices.length)
  const pages = []
  for (let index = 0; index < invoiceMarkup.length; index += 2) {
    const cards = invoiceMarkup.slice(index, index + 2).map(markup => {
      return markup.replace('<div class="items">', `${draft ? '<div class="draft-watermark">BORRADOR · SIN VALIDEZ FISCAL</div>' : ''}<div class="items">`)
    })
    pages.push(`<article class="a4-sheet">${cards.join('')}</article>`)
  }
  const css = `
    @page { size: A4 portrait; margin: 0; }
    html,body { width:210mm; margin:0; padding:0; }
    .a4-sheet { position:relative; width:210mm; height:297mm; overflow:hidden; break-after:page; page-break-after:always; }
    .a4-sheet:last-child { break-after:auto; page-break-after:auto; }
    .a4-sheet::after { content:''; position:absolute; left:4mm; right:4mm; top:148mm; border-top:0.15mm dashed #b0b0b0; }
    .a4-sheet > .invoice-page { width:210mm; height:148mm; break-before:auto; break-after:auto; break-inside:avoid; page-break-before:auto; page-break-after:auto; page-break-inside:avoid; }
    .client-name-erase { width:110mm; }
    .client-address-erase { width:110mm; }
    .client-name { width:109mm; }
    .client-address { width:109mm; }
    .draft-watermark { position:absolute; top:94mm; left:15mm; width:180mm; color:#a00000; font:bold 15pt Arial,sans-serif; text-align:center; }
  `
  const head = base.slice(0, base.indexOf('<body>')).replace('</head>', `<style>${css}</style></head>`)
  return head + '<body>' + pages.join('') + '</body></html>'
}

function main() {
  const draft = process.argv.includes('--draft')
  let invoices
  if (draft) {
    const plan = JSON.parse(fs.readFileSync(path.join(DIRECTORY, 'batch-plan.json'), 'utf8'))
    const h = plan.header
    invoices = plan.invoices.map(i => ({ ...i, cod_cliente: i.cliente, nro_lugar_entrega: i.punto, prefijo: 0, numero: i.sequence, fecha_operacion: plan.fiscalDate, razon_social: h.razon_social, dom_fiscal1: h.dom_fiscal1, cuit: h.cuit, categoria: h.categoria, cae: '', fecha_vencimiento_cae: '', remitos_facturados: i.remitosFacturados, items: [{ cantidad: i.cantidad, precio: 8500, importe: i.total, denominacion: 'CONTENIDO X 20L' }, { cantidad: 1, precio: 0, importe: 0, denominacion: i.periodoDetalle }] }))
  } else {
    invoices = JSON.parse(fs.readFileSync(path.join(DIRECTORY, 'authorized-invoices.json'), 'utf8'))
    assert.equal(invoices.length, 59)
    assert.equal(new Set(invoices.map(i => i.numero)).size, 59)
    assert.equal(invoices.reduce((sum, i) => sum + i.total, 0), 7318500)
    assert.ok(invoices.every(i => /^\d{14}$/.test(i.cae) && i.prefijo === 7 && i.tipo_comprobante === 'FB'))
    assert.ok(invoices.every((i, index) => i.sequence === index + 1 && (index === 0 || i.punto >= invoices[index - 1].punto)))
  }
  const fileName = draft ? 'BORRADOR-dos-facturas-por-A4.html' : 'FACTURAS-FACULTAD-JUNIO-JULIO-2026-2-POR-A4.html'
  const output = path.join(DIRECTORY, fileName)
  fs.writeFileSync(output, renderTwoPerA4(invoices, { draft }))
  console.log(JSON.stringify({ html: output, invoices: invoices.length, a4Pages: Math.ceil(invoices.length / 2), draft }, null, 2))
}

module.exports = { renderTwoPerA4 }
if (require.main === module) main()
