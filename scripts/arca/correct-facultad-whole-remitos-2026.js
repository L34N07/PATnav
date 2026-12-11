/* Corrects ONLY the 13 invoices explicitly approved for NC, then reissues their
 * five delivery points with whole remitos. Reuses the app's NC transaction.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const assert = require('node:assert/strict')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { ArcaApiProvider } = require('./arca-api-provider')
const { MovimientosRepository } = require('./movimientos-repository')
const { getUltimoComprobante, postFactura, postCreditNote } = require('./arca-api-read-only-client')
const { splitRemitos } = require('./facultad-billing-service')
const { authorizeBatch, invoiceRecord, atomicJson, localDate, validateLiveSource, saveAuthorized, verifySaved, appendLedger } = require('./bill-facultad-june-july-2026')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')
const DIRECTORY = path.resolve(__dirname, '../../outputs/facultad-junio-julio-2026')
const STATE_PATH = path.join(DIRECTORY, 'correction-remitos-enteros.json')
const LEDGER = path.resolve(__dirname, '../../records/facultad-billing-ledger.csv')
const ORIGINALS = Object.freeze([49267,49268,49269,49271,49272,49278,49279,49280,49307,49308,49309,49312,49313])
const POINTS = Object.freeze([1,3,15,51,55])
const esc = value => String(value ?? '').replace(/'/g, "''")
const csv = value => `"${String(value ?? '').replace(/"/g, '""')}"`
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')

function assertWholeRemitos(points, invoices) {
  const expected = new Map(points.flatMap(point => point.remitos.map(r => [`${point.cliente}/${point.punto}/${r.prefijo}/${r.numero}`, r.contenidos20])))
  for (const invoice of invoices) {
    assert.ok(invoice.total <= 320000 && invoice.total > 0)
    assert.equal(invoice.total, invoice.cantidad * 8500)
    for (const r of invoice.remitos) {
      const key = `${invoice.cliente}/${invoice.punto}/${r.prefijo}/${r.numero}`
      assert.ok(expected.has(key), `Remito repetido o fuera de alcance: ${key}`)
      assert.equal(r.contenidos20, expected.get(key), `Remito fraccionado: ${key}`)
      expected.delete(key)
    }
  }
  assert.equal(expected.size, 0, 'Faltan remitos completos por facturar.')
}

function planReplacements(originalPlan) {
  const points = originalPlan.points.filter(point => POINTS.includes(point.punto))
  assert.deepEqual(points.map(point => point.punto), POINTS)
  const invoices = points.flatMap(point => splitRemitos(point.remitos, 8500, 320000, '2026-06-01', '2026-07-01').map(part => ({
    cliente: point.cliente, punto: point.punto, domicilio: point.domicilio, observacionesDomicilio: point.observacionesDomicilio,
    orden: part.orden, totalDocumentos: part.totalDocumentos, cantidad: part.cantidad, total: part.total,
    remitos: part.remitos, remitosFacturados: part.remitosFacturados,
    periodoDetalle: `ALQUILER - JUNIO Y JULIO 2026${part.totalDocumentos > 1 ? ` - PARTE ${part.orden} DE ${part.totalDocumentos}` : ''}`
  }))).map((invoice, index) => ({ ...invoice, sequence: index + 1 }))
  assert.equal(invoices.length, 13)
  assert.equal(invoices.reduce((sum, i) => sum + i.total, 0), 3153500)
  assertWholeRemitos(points, invoices)
  return { batch: 'FACULTAD-202606-202607-REMITOS-ENTEROS-V1', fiscalDate: localDate(), coverageEnd: '2026-07-01', header: originalPlan.header, points, invoices }
}

function readOriginals(sql) {
  return sql.queryJson(`SET NOCOUNT ON;SELECT CAST(v.numero AS int) AS numero,CAST(v.cod_cliente AS int) AS cliente,CAST(v.nro_lugar_entrega AS int) AS punto,
    LTRIM(RTRIM(v.cae)) AS cae,CONVERT(varchar(10),v.fecha_operacion,23) AS fecha,CONVERT(varchar(10),v.fecha_vencimiento,23) AS periodo,
    CONVERT(varchar(10),v.fecha_vencimiento_cae,23) AS vence,LTRIM(RTRIM(COALESCE(v.Mcampo_control,''))) AS control,
    CONVERT(varchar(max),v.remitos_facturados) AS remitos,
    CAST(vi.orden AS int) AS orden,CAST(vi.cod_item AS int) AS cod_item,CAST(vi.cantidad AS decimal(18,2)) AS cantidad,
    CAST(vi.precio AS decimal(18,2)) AS precio,CAST(vi.importe AS decimal(18,2)) AS importe,CAST(vi.tasa_iva AS decimal(18,2)) AS tasa_iva,
    (SELECT COUNT(*) FROM dbo.CobrosAplicados ca WHERE LTRIM(RTRIM(ca.tipo_comprobante))='FB' AND ca.prefijo=7 AND ca.numero=v.numero) AS pagos,
    (SELECT COUNT(*) FROM dbo.Cobros c WHERE LTRIM(RTRIM(c.tipo_comprobante_cobro))='FB' AND c.prefijo_recibo=7 AND c.numero_recibo=v.numero) AS cobros,
    (SELECT COUNT(*) FROM dbo.MovFisicos m WHERE LTRIM(RTRIM(m.tipo_comprobante))='FB' AND m.prefijo_remito=7 AND m.numero_remito=v.numero) AS movimientos
    FROM dbo.Ventas v JOIN dbo.VentasItems vi ON vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero
    WHERE LTRIM(RTRIM(v.tipo_comprobante))='FB' AND v.prefijo=7 AND v.numero IN (${ORIGINALS.join(',')}) ORDER BY v.numero,vi.orden FOR JSON PATH,INCLUDE_NULL_VALUES;`) || []
}

function creditRecord(state, original) {
  const record = invoiceRecord(state.plan, original, original.numero)
  record.venta.cae = original.cae
  record.venta.fecha_operacion = original.fecha_operacion
  return record
}

async function nextIdentity(sql, provider, tipo, cbteTipo) {
  const next = await getUltimoComprobante({ environment: 'produccion', representada: provider.representada, ptoVta: 7, cbteTipo })
  assert.ok(next.ok && Number.isInteger(next.proximoComprobante) && next.proximoComprobante > 0, `No se pudo consultar la serie ${tipo}/7.`)
  const number = next.proximoComprobante
  const existing = sql.queryJson(`SET NOCOUNT ON;SELECT
    (SELECT COUNT(*) FROM dbo.Ventas WHERE LTRIM(RTRIM(tipo_comprobante))='${tipo}' AND prefijo=7 AND numero=${number}) AS ventas,
    (SELECT COUNT(*) FROM dbo.Cobros WHERE LTRIM(RTRIM(tipo_comprobante_cobro))='${tipo}' AND prefijo_recibo=7 AND numero_recibo=${number}) AS cobros
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;`)
  assert.equal(Number(existing.ventas), 0, `${tipo}/7-${number} ya existe.`)
  assert.equal(Number(existing.cobros), 0, `${tipo}/7-${number} ya existe como Cobro.`)
  return next
}

function verifyCredit(sql, original, approval) {
  const row = sql.queryJson(`SET NOCOUNT ON;SELECT CAST(v.cod_cliente AS int) AS cliente,CAST(v.nro_lugar_entrega AS int) AS punto,
    LTRIM(RTRIM(v.cae)) AS cae,LTRIM(RTRIM(v.Mcampo_control)) AS control,
    CONVERT(varchar(10),v.fecha_vencimiento_cae,23) AS vence,CONVERT(varchar(max),v.remitos_facturados) AS remitos,
    (SELECT SUM(vi.importe) FROM dbo.VentasItems vi WHERE vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero) AS total,
    (SELECT COUNT(*) FROM dbo.Ventas old WHERE LTRIM(RTRIM(old.tipo_comprobante))='FB' AND old.prefijo=7 AND old.numero=${original.numero}) AS originales
    FROM dbo.Ventas v WHERE LTRIM(RTRIM(v.tipo_comprobante))='NB' AND v.prefijo=7 AND v.numero=${approval.numero}
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES;`)
  if (!row) return false
  assert.equal(row.cliente, original.cliente)
  assert.equal(row.punto, original.punto)
  assert.equal(row.cae, approval.cae)
  assert.equal(row.vence, approval.vence)
  assert.equal(row.control, 'N')
  assert.equal(row.remitos, original.remitos_facturados)
  assert.equal(Number(row.total), original.total)
  assert.equal(Number(row.originales), 0)
  return true
}

function markLedgerCredit(original, approval) {
  const lines = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/)
  let matches = 0
  const updated = lines.map(line => {
    if (!line.includes(`;"FB";"7";"${original.numero}";`)) return line
    matches += 1
    const fields = []
    let field = '', quoted = false
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') { if (quoted && line[i + 1] === '"') { field += '"'; i++ } else quoted = !quoted }
      else if (line[i] === ';' && !quoted) { fields.push(field); field = '' } else field += line[i]
    }
    fields.push(field)
    assert.equal(fields.length, 15, 'El formato del ledger cambio.')
    fields[13] = 'ACREDITADA'
    fields[14] = JSON.stringify({ notaCredito: `NB/7-${approval.numero}`, caeNotaCredito: approval.cae, motivo: 'Refacturacion con remitos completos; cada remito en una sola factura.' })
    return fields.map(csv).join(';')
  })
  assert.equal(matches, 1, `La factura ${original.numero} no tiene una unica fila de ledger.`)
  const temp = LEDGER + '.tmp'
  fs.writeFileSync(temp, updated.join('\n'))
  fs.renameSync(temp, LEDGER)
}

function finalize(sql, state) {
  for (const original of state.originals) {
    const entry = state.credits.entries.find(e => e.sequence === original.sequence)
    assert.equal(entry?.status, 'SAVED')
    assert.ok(verifyCredit(sql, original, entry.approval))
  }
  const replacements = state.plan.invoices.map(invoice => {
    const entry = state.replacements.entries.find(e => e.sequence === invoice.sequence)
    assert.equal(entry?.status, 'SAVED')
    assert.ok(verifySaved(sql, state.plan, invoice, entry.approval))
    return { ...invoice, tipo_comprobante: 'FB', prefijo: 7, numero: entry.approval.numero,
      fecha_operacion: state.plan.fiscalDate, cod_cliente: invoice.cliente, nro_lugar_entrega: invoice.punto,
      remitos_facturados: invoice.remitosFacturados, cae: entry.approval.cae, fecha_vencimiento_cae: entry.approval.vence,
      razon_social: state.plan.header.razon_social, dom_fiscal1: state.plan.header.dom_fiscal1, cuit: state.plan.header.cuit, categoria: state.plan.header.categoria,
      items: [{ orden: 1, cod_item: 1, cantidad: invoice.cantidad, precio: 8500, importe: invoice.total, denominacion: 'CONTENIDO X 20L' }, { orden: 2, cod_item: null, cantidad: 1, precio: 0, importe: 0, denominacion: invoice.periodoDetalle }] }
  })
  assertWholeRemitos(state.plan.points, replacements)
  const active = state.originalInvoices.filter(invoice => !ORIGINALS.includes(invoice.numero)).concat(replacements)
    .sort((a, b) => a.cliente - b.cliente || a.punto - b.punto || a.orden - b.orden).map((invoice, index) => ({ ...invoice, sequence: index + 1 }))
  assert.equal(active.length, 59)
  assert.equal(active.reduce((sum, invoice) => sum + invoice.total, 0), 7318500)
  assert.equal(active.some(invoice => ORIGINALS.includes(invoice.numero)), false)
  const originalPlan = JSON.parse(fs.readFileSync(path.join(DIRECTORY, 'batch-plan.json'), 'utf8'))
  assertWholeRemitos(originalPlan.points, active)
  atomicJson(path.join(DIRECTORY, 'authorized-invoices.json'), active)
  const headers = 'orden;cliente;punto;direccion;dependencia;parte;partes;tipo;prefijo;numero;cantidad_20L;precio_20L;total;fecha;cae;vencimiento_cae;remitos\n'
  const lines = active.map(i => [i.sequence,i.cliente,i.punto,i.domicilio,i.observacionesDomicilio,i.orden,i.totalDocumentos,'FB',7,i.numero,i.cantidad,8500,i.total,i.fecha_operacion,i.cae,i.fecha_vencimiento_cae,i.remitos_facturados].map(csv).join(';'))
  fs.writeFileSync(path.join(DIRECTORY, 'facturas-autorizadas.csv'), '\ufeff' + headers + lines.join('\n') + '\n')
  state.completedAt = new Date().toISOString()
  atomicJson(STATE_PATH, state)
  console.log(JSON.stringify({ corrected: true, creditNotes: state.credits.entries.map(e => ({ original: state.originals.find(i => i.sequence === e.sequence).numero, notaCredito: e.approval.numero })), newInvoices: replacements.map(i => ({ punto: i.punto, numero: i.numero, cantidad: i.cantidad, total: i.total })), totalNC: 3153500, totalNew: 3153500, activeInvoices: active.length, activeTotal: 7318500 }, null, 2))
}

async function main() {
  const mode = process.argv[2]
  if (!['--prepare', '--execute'].includes(mode)) throw new Error('Use --prepare o --execute.')
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const providerFor = fiscalDate => new ArcaApiProvider({ environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, concepto: 1, fechaHomologacion: fiscalDate, legacyPriceMode: 'gross', includeEmail: false })
  if (mode === '--prepare') {
    if (fs.existsSync(STATE_PATH)) throw new Error('Ya existe la correccion; use --execute para reanudar.')
    const originalInvoices = JSON.parse(fs.readFileSync(path.join(DIRECTORY, 'authorized-invoices.json'), 'utf8'))
    const originalPlan = JSON.parse(fs.readFileSync(path.join(DIRECTORY, 'batch-plan.json'), 'utf8'))
    const plan = planReplacements(originalPlan)
    const originals = originalInvoices.filter(i => ORIGINALS.includes(i.numero)).sort((a, b) => a.numero - b.numero).map((invoice, index) => ({ ...invoice, sequence: index + 1 }))
    assert.deepEqual(originals.map(i => i.numero), ORIGINALS)
    const snapshots = readOriginals(sql)
    assert.equal(snapshots.length, 13)
    for (const original of originals) {
      const row = snapshots.find(r => r.numero === original.numero)
      assert.ok(row)
      assert.equal(row.cliente, 1130)
      assert.equal(row.punto, original.punto)
      assert.equal(row.cae, original.cae)
      assert.equal(row.control, '')
      assert.equal(row.remitos, original.remitos_facturados)
      assert.equal(Number(row.cantidad), original.cantidad)
      assert.equal(Number(row.importe), original.total)
      assert.equal(Number(row.precio), 8500)
      assert.equal(Number(row.tasa_iva), 21)
      assert.equal(Number(row.cod_item), 1)
      assert.equal(Number(row.pagos) + Number(row.cobros) + Number(row.movimientos), 0, 'La factura tiene movimientos posteriores que requieren revisar la NC.')
    }
    validateLiveSource(sql, plan, { entries: originals.map(i => ({ approval: { numero: i.numero } })) })
    const config = sql.queryJson(`SET NOCOUNT ON;SELECT (SELECT COUNT(*) FROM dbo.TipoComprobante WHERE LTRIM(RTRIM(tipo_comprobante))='NB') AS tiposNB,(SELECT COUNT(*) FROM dbo.Talonario WHERE LTRIM(RTRIM(tipo_comprobante))='NB' AND prefijo=7) AS talNB FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;`)
    assert.equal(Number(config.tiposNB), 1)
    assert.ok(Number(config.talNB) <= 1)
    const state = { version: 1, preparedAt: new Date().toISOString(), plan, originalInvoices, originals, snapshots, credits: { entries: [] }, replacements: { entries: [] } }
    const provider = providerFor(plan.fiscalDate)
    for (const original of originals) {
      const preview = provider.buildCreditNotePreview(creditRecord(state, original))
      assert.equal(preview.warnings.length, 0, preview.warnings.join(' '))
      assert.equal(preview.totals.arcaEstimatedGrossTotal, original.total)
      assert.equal(preview.payload.comprobantesAsociados[0].nro, original.numero)
    }
    for (const invoice of plan.invoices) {
      const preview = provider.buildAuthorizationPreview(invoiceRecord(plan, invoice, null))
      assert.equal(preview.warnings.length, 0, preview.warnings.join(' '))
      assert.equal(preview.totals.arcaEstimatedGrossTotal, invoice.total)
    }
    const nc = await nextIdentity(sql, provider, 'NB', 8)
    const fb = await nextIdentity(sql, provider, 'FB', 6)
    state.planHash = hash({ plan, originals })
    atomicJson(STATE_PATH, state)
    console.log(JSON.stringify({ prepared: true, creditNotes: 13, replacements: 13, total: 3153500, nextNC: nc.proximoComprobante, nextFB: fb.proximoComprobante, points: POINTS, wholeRemitos: true }, null, 2))
    return
  }
  const state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
  assert.equal(state.planHash, hash({ plan: state.plan, originals: state.originals }))
  assert.equal(state.plan.fiscalDate, localDate())
  const lockFile = path.join(DIRECTORY, 'correction.lock')
  const lock = fs.openSync(lockFile, 'wx')
  try {
    fs.writeFileSync(lock, String(process.pid))
    const provider = providerFor(state.plan.fiscalDate)
    const repository = new MovimientosRepository(sql)
    await authorizeBatch({ plan: { batch: state.plan.batch + '-NC', invoices: state.originals }, journal: state.credits,
      persist: () => atomicJson(STATE_PATH, state), expectedType: 8, idempotencyKeyFor: original => `PROD-NC-FB-7-${original.numero}`,
      preflight: async original => {
        const current = readOriginals(sql).find(i => i.numero === original.numero)
        assert.ok(current && current.cae === original.cae && Number(current.importe) === original.total, 'Cambio la factura original.')
        return nextIdentity(sql, provider, 'NB', 8)
      },
      buildPreview: original => provider.buildCreditNotePreview(creditRecord(state, original)), post: postCreditNote,
      save: async (original, approval) => {
        if (!verifyCredit(sql, original, approval)) {
          repository.convertAuthorizedInvoiceToCredit({ original: { tipoComprobante: 'FB', prefijo: 7, numero: original.numero }, credit: { ptoVta: 7, cbteNro: approval.numero, cae: approval.cae, caeFchVto: approval.vence }, fechaEmision: state.plan.fiscalDate })
          assert.ok(verifyCredit(sql, original, approval))
        }
      }, ledger: async (original, approval) => markLedgerCredit(original, approval),
      progress: (original, approval) => console.log(`NC ${original.sequence}/13: NB/7-${approval.numero} anula FB/7-${original.numero} total ${original.total}`)
    })
    assert.equal(state.credits.entries.filter(e => e.status === 'SAVED').length, 13)
    validateLiveSource(sql, state.plan, state.replacements)
    await authorizeBatch({ plan: state.plan, journal: state.replacements, persist: () => atomicJson(STATE_PATH, state),
      preflight: () => nextIdentity(sql, provider, 'FB', 6), buildPreview: invoice => provider.buildAuthorizationPreview(invoiceRecord(state.plan, invoice, null)),
      post: postFactura, save: (invoice, approval, journal) => saveAuthorized(sql, state.plan, invoice, approval, journal),
      ledger: (invoice, approval) => appendLedger(state.plan, invoice, approval),
      progress: (invoice, approval) => console.log(`FB ${invoice.sequence}/13: FB/7-${approval.numero} punto ${invoice.punto} parte ${invoice.orden}/${invoice.totalDocumentos} total ${invoice.total}`)
    })
    finalize(sql, state)
  } finally { fs.closeSync(lock); fs.unlinkSync(lockFile) }
}

module.exports = { assertWholeRemitos, planReplacements, nextIdentity, verifyCredit, markLedgerCredit }
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
