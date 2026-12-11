/* One-time June/July 2026 batch approved by the user. --prepare is read-only;
 * --authorize issues only the immutable 59-invoice plan and journals every CAE.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const assert = require('node:assert/strict')
const { PythonOdbcSqlServer } = require('./local-sql-server')
const { FacultadBillingService } = require('./facultad-billing-service')
const { ArcaApiProvider } = require('./arca-api-provider')
const { PendingFiscalPreflight } = require('./pending-fiscal-preflight')
const { postFactura, getUltimoComprobante } = require('./arca-api-read-only-client')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

const DIRECTORY = path.resolve(__dirname, '../../outputs/facultad-junio-julio-2026')
const PLAN_PATH = path.join(DIRECTORY, 'batch-plan.json')
const JOURNAL_PATH = path.join(DIRECTORY, 'authorization-journal.json')
const LEDGER_PATH = path.resolve(__dirname, '../../records/facultad-billing-ledger.csv')
const SETTINGS = Object.freeze({ periodoDesde: '2026-06', periodoHasta: '2026-07', precio20: 8500, minimoFactura: 0, topeFactura: 320000 })
const sqlString = value => String(value ?? '').replace(/'/g, "''")
const csv = value => `"${String(value ?? '').replace(/"/g, '""')}"`
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const key = remito => `${remito.prefijo}/${remito.numero}`

function atomicJson(file, value) {
  const temporary = file + '.tmp'
  const descriptor = fs.openSync(temporary, 'w')
  try { fs.writeFileSync(descriptor, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(descriptor) } finally { fs.closeSync(descriptor) }
  fs.renameSync(temporary, file)
}

function localDate() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Tucuman', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

function caeDate(value) {
  const raw = String(value || '')
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(raw)
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
  throw new Error('La autorizacion no tiene vencimiento CAE valido.')
}

function approvalFrom(result) {
  const body = result?.response || {}
  return {
    resultado: body.resultado || body.result || body.Resultado,
    numero: Number(body.cbteNro ?? body.cbte_nro ?? body.numero),
    cae: String(body.cae || body.CAE || ''),
    vence: caeDate(body.caeFchVto || body.vencimientoCAE || body.fecha_vencimiento_cae),
    punto: Number(body.ptoVta ?? body.pto_vta),
    tipo: Number(body.cbteTipo ?? body.cbte_tipo),
    observaciones: body.observaciones || [], errores: body.errores || []
  }
}

function parsedRemitos(value) {
  const text = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const matches = [...text.matchAll(/Prefijo\s*:\s*(\d+)\s*Numeros\s*:\s*([\d,\s]+)/gi)]
  if (text.trim() && !matches.length) throw new Error('Hay una referencia de remitos que no se puede interpretar; revisar antes de emitir.')
  return matches.flatMap(match => [...match[2].matchAll(/\d+/g)].map(number => `${Number(match[1])}/${Number(number[0])}`))
}

function createPlan(approved, header, fiscalDate) {
  const points = approved.candidatos.filter(point => point.estado === 'listo').sort((a, b) => a.cliente - b.cliente || a.punto - b.punto)
  const invoices = points.flatMap(point => point.divisiones.map(part => ({
    sequence: 0, cliente: point.cliente, punto: point.punto, domicilio: point.domicilio,
    observacionesDomicilio: point.observacionesDomicilio, orden: part.orden,
    totalDocumentos: part.totalDocumentos, cantidad: part.cantidad, total: part.total,
    remitos: part.remitos, remitosFacturados: part.remitosFacturados,
    periodoDetalle: 'ALQUILER - JUNIO Y JULIO 2026' + (part.totalDocumentos > 1 ? ` - PARTE ${part.orden} DE ${part.totalDocumentos}` : '')
  }))).map((invoice, index) => ({ ...invoice, sequence: index + 1 }))
  assert.equal(points.length, 51)
  assert.equal(invoices.length, 59)
  assert.equal(invoices.reduce((sum, invoice) => sum + invoice.total, 0), 7318500)
  assert.equal(invoices.reduce((sum, invoice) => sum + invoice.cantidad, 0), 861)
  const allocated = new Map()
  for (const invoice of invoices) {
    assert.equal(invoice.cliente, 1130)
    assert.equal(invoice.total, invoice.cantidad * SETTINGS.precio20)
    assert.ok(invoice.total > 0 && invoice.total <= SETTINGS.topeFactura)
    for (const remito of invoice.remitos) {
      const id = `${invoice.cliente}/${invoice.punto}/${key(remito)}`
      allocated.set(id, (allocated.get(id) || 0) + remito.contenidos20)
    }
  }
  for (const point of points) for (const remito of point.remitos) {
    const id = `${point.cliente}/${point.punto}/${key(remito)}`
    assert.equal(allocated.get(id), remito.contenidos20)
    allocated.delete(id)
  }
  assert.equal(allocated.size, 0)
  return { batch: 'FACULTAD-202606-202607-SIN-MINIMO', preparedAt: new Date().toISOString(), fiscalDate, coverageEnd: '2026-07-01', settings: SETTINGS, header, points, invoices }
}

function invoiceRecord(plan, invoice, number) {
  const h = plan.header
  return {
    venta: { tipo_comprobante: 'FB', prefijo: 7, numero: number, fecha_operacion: plan.fiscalDate + 'T00:00:00', fecha_vencimiento: plan.coverageEnd + 'T00:00:00', cod_cliente: invoice.cliente, nro_lugar_entrega: invoice.punto, tipo_facturacion: 1, cod_categoria: h.cod_categoria, cae: null },
    cliente: { cod_cliente: invoice.cliente, razon_social: h.razon_social, cuit: h.cuit, cod_categoria: h.cod_categoria },
    categoriaIva: { cod_categoria: h.cod_categoria, categoria: h.categoria, tipofactura: h.tipofactura },
    items: [{ orden: 1, cod_item: 1, cantidad: invoice.cantidad, precio: SETTINGS.precio20, importe: invoice.total, tasa_iva: 21, denominacion: 'CONTENIDO X 20L' }]
  }
}

function currentInvoices(sql) {
  return sql.queryJson(`SET NOCOUNT ON;
SELECT CAST(v.cod_cliente AS int) AS cliente,CAST(v.nro_lugar_entrega AS int) AS punto,
 LTRIM(RTRIM(v.tipo_comprobante)) AS tipo,CAST(v.prefijo AS int) AS prefijo,CAST(v.numero AS int) AS numero,
 CONVERT(varchar(max),v.remitos_facturados) AS remitos
FROM dbo.Ventas v WHERE v.cod_cliente=1130 AND LTRIM(RTRIM(v.tipo_comprobante)) IN ('FA','FB') AND COALESCE(v.Mcampo_control,'')<>'N'
 AND NULLIF(LTRIM(RTRIM(CONVERT(varchar(max),v.remitos_facturados))),'') IS NOT NULL
FOR JSON PATH,INCLUDE_NULL_VALUES;`) || []
}

function validateLiveSource(sql, plan, journal) {
  const live = new FacultadBillingService(sql).buildPreview(SETTINGS)
  const livePoints = new Map(live.candidatos.map(point => [`${point.cliente}/${point.punto}`, point]))
  for (const point of plan.points) {
    const fresh = livePoints.get(`${point.cliente}/${point.punto}`)
    assert.ok(fresh, `Falta el punto ${point.punto}`)
    assert.equal(fresh.contenidos10, 0)
    assert.equal(fresh.total, point.total)
    const normalize = remitos => remitos.map(r => [r.prefijo, r.numero, r.fecha, r.contenidos20]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
    assert.deepEqual(normalize(fresh.remitos), normalize(point.remitos), `Cambiaron los RR del punto ${point.punto}`)
  }
  const ownNumbers = new Set(journal.entries.filter(entry => entry.approval).map(entry => entry.approval.numero))
  const expected = new Set(plan.points.flatMap(point => point.remitos.map(r => `${point.cliente}/${point.punto}/${key(r)}`)))
  for (const invoice of currentInvoices(sql)) {
    if (invoice.tipo === 'FB' && invoice.prefijo === 7 && ownNumbers.has(invoice.numero)) continue
    for (const remito of parsedRemitos(invoice.remitos)) {
      if (expected.has(`${invoice.cliente}/${invoice.punto}/${remito}`)) throw new Error(`RR ${remito} de ${invoice.cliente}/${invoice.punto} ya facturado en ${invoice.tipo}/${invoice.prefijo}-${invoice.numero}.`)
    }
  }
}

function verifySaved(sql, plan, invoice, approval) {
  const row = sql.queryJson(`SET NOCOUNT ON;
SELECT CAST(v.cod_cliente AS int) AS cliente,CAST(v.nro_lugar_entrega AS int) AS punto,
 LTRIM(RTRIM(v.cae)) AS cae,CONVERT(varchar(10),v.fecha_vencimiento_cae,23) AS vence,
 CONVERT(varchar(10),v.fecha_operacion,23) AS fecha,CONVERT(varchar(10),v.fecha_vencimiento,23) AS periodo,
 CONVERT(varchar(max),v.remitos_facturados) AS remitos,
 (SELECT COUNT(*) FROM dbo.VentasItems vi WHERE vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero) AS items,
 (SELECT SUM(vi.cantidad) FROM dbo.VentasItems vi WHERE vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero AND vi.cod_item=1 AND vi.precio=8500 AND vi.tasa_iva=21) AS cantidad,
 (SELECT SUM(vi.importe) FROM dbo.VentasItems vi WHERE vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero) AS total
FROM dbo.Ventas v WHERE LTRIM(RTRIM(v.tipo_comprobante))='FB' AND v.prefijo=7 AND v.numero=${approval.numero}
FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES;`)
  if (!row) return false
  assert.equal(row.cliente, invoice.cliente)
  assert.equal(row.punto, invoice.punto)
  assert.equal(row.cae, approval.cae)
  assert.equal(row.vence, approval.vence)
  assert.equal(row.fecha, plan.fiscalDate)
  assert.equal(row.periodo, plan.coverageEnd)
  assert.equal(row.remitos, invoice.remitosFacturados)
  assert.equal(Number(row.items), 1)
  assert.equal(Number(row.cantidad), invoice.cantidad)
  assert.equal(Number(row.total), invoice.total)
  return true
}

function saveAuthorized(sql, plan, invoice, approval, journal) {
  if (verifySaved(sql, plan, invoice, approval)) return
  const own = journal.entries.filter(entry => entry.status === 'SAVED').map(entry => entry.approval.numero)
  const sourcePoint = plan.points.find(point => point.cliente === invoice.cliente && point.punto === invoice.punto)
  const remitoPredicate = sourcePoint.remitos.map(r => `CONVERT(varchar(max),remitos_facturados) LIKE '%${r.numero}%'`).join(' OR ')
  sql.executeWriteBatch(`SET XACT_ABORT ON;BEGIN TRANSACTION;
IF EXISTS(SELECT 1 FROM dbo.Ventas WITH(UPDLOCK,HOLDLOCK) WHERE LTRIM(RTRIM(tipo_comprobante))='FB' AND prefijo=7 AND numero=${approval.numero}) THROW 55800,'La identidad FB/7 ya existe.',1;
IF EXISTS(SELECT 1 FROM dbo.Cobros WITH(UPDLOCK,HOLDLOCK) WHERE LTRIM(RTRIM(tipo_comprobante_cobro))='FB' AND prefijo_recibo=7 AND numero_recibo=${approval.numero}) THROW 55801,'La identidad FB/7 esta usada por un Cobro.',1;
IF EXISTS(SELECT 1 FROM dbo.Ventas WITH(UPDLOCK,HOLDLOCK) WHERE cod_cliente=${invoice.cliente} AND nro_lugar_entrega=${invoice.punto}
 AND LTRIM(RTRIM(tipo_comprobante)) IN ('FA','FB') AND COALESCE(Mcampo_control,'')<>'N'
 ${own.length ? `AND NOT(LTRIM(RTRIM(tipo_comprobante))='FB' AND prefijo=7 AND numero IN (${own.join(',')}))` : ''}
 AND (${remitoPredicate})) THROW 55802,'Uno o mas RR del punto ya fueron facturados por otra operacion.',1;
INSERT INTO dbo.Ventas(tipo_comprobante,prefijo,numero,fecha_operacion,cod_cliente,nro_lugar_entrega,fecha_vencimiento,remitos_facturados,Mcampo_control,cae,fecha_vencimiento_cae,tipo_facturacion,numero_ci,saca_v)
VALUES('FB',7,${approval.numero},'${plan.fiscalDate}',${invoice.cliente},${invoice.punto},'${plan.coverageEnd}','${sqlString(invoice.remitosFacturados)}',NULL,'${sqlString(approval.cae)}','${approval.vence}',1,NULL,NULL);
INSERT INTO dbo.VentasItems(tipo_comprobante,prefijo,numero,orden,cod_item,cantidad,precio,importe,tasa_iva,litros_abonados)
VALUES('FB',7,${approval.numero},1,1,${invoice.cantidad},8500,${invoice.total},21,NULL);
UPDATE dbo.Talonario SET ult_numero=CASE WHEN COALESCE(ult_numero,0)<${approval.numero} THEN ${approval.numero} ELSE ult_numero END WHERE LTRIM(RTRIM(tipo_comprobante))='FB' AND prefijo=7;
IF @@ROWCOUNT<>1 THROW 55803,'No hay una unica serie FB/7 en Talonario.',1;
COMMIT TRANSACTION;`)
  assert.ok(verifySaved(sql, plan, invoice, approval), 'No se pudo verificar la factura guardada.')
}

function appendLedger(plan, invoice, approval) {
  const content = fs.existsSync(LEDGER_PATH) ? fs.readFileSync(LEDGER_PATH, 'utf8') : ''
  const rows = content.split(/\r?\n/).filter(Boolean)
  if (rows.slice(1).some(row => row.includes(`;"FB";"7";"${approval.numero}";`))) return
  if (!content) fs.writeFileSync(LEDGER_PATH, 'fecha_registro;cliente;punto;periodos;remitos;precio_x20;cantidad_x20;total;tipo;prefijo;numero;cae;vencimiento_cae;estado;observaciones\n')
  const periods = [...new Set(invoice.remitos.map(r => r.fecha.slice(0, 7)))].sort().join(',')
  fs.appendFileSync(LEDGER_PATH, [new Date().toISOString(), invoice.cliente, invoice.punto, periods, invoice.remitosFacturados, 8500, invoice.cantidad, invoice.total, 'FB', 7, approval.numero, approval.cae, approval.vence, 'AUTORIZADA', JSON.stringify(approval.observaciones)].map(csv).join(';') + '\n')
}

async function authorizeBatch({ plan, journal, persist, preflight, buildPreview, post, save, ledger, progress, expectedType = 6, idempotencyKeyFor }) {
  for (const invoice of plan.invoices) {
    let entry = journal.entries.find(value => value.sequence === invoice.sequence)
    if (entry?.status === 'SAVED') continue
    if (entry?.status === 'REJECTED' || entry?.status === 'INVALID_APPROVAL') throw new Error(`La factura ${invoice.sequence} requiere revisar la respuesta guardada.`)
    if (!entry?.approval) {
      if (!entry) {
        const next = await preflight(invoice)
        const preview = buildPreview(invoice, next.proximoComprobante)
        assert.ok(Math.abs(preview.totals.grossTotalDelta) <= 0.05)
        assert.equal(preview.totals.legacyGrossTotal, invoice.total)
        assert.equal(preview.totals.arcaEstimatedGrossTotal, invoice.total)
        assert.ok(!preview.payload.email, 'Este lote no envia emails.')
        assert.ok(preview.warnings.length === 0, preview.warnings.join(' '))
        entry = { sequence: invoice.sequence, status: 'REQUESTED', expectedNumber: next.proximoComprobante, idempotencyKey: idempotencyKeyFor ? idempotencyKeyFor(invoice) : `PROD-${plan.batch}-C${invoice.cliente}-P${invoice.punto}-PARTE${invoice.orden}-${hash(invoice).slice(0, 16)}`, payload: preview.payload, requestedAt: new Date().toISOString() }
        journal.entries.push(entry)
        persist(journal)
      }
      const result = await post({ payload: entry.payload, idempotencyKey: entry.idempotencyKey })
      // Save the complete response before validating or touching NAVIERA.
      entry.response = result
      persist(journal)
      if (!result.ok || (result.response?.resultado || result.response?.result || result.response?.Resultado) !== 'A') {
        entry.status = 'REJECTED'; persist(journal)
        throw new Error(`ARCA no aprobo la factura ${invoice.sequence}: HTTP ${result.statusCode}. Revisar el journal.`)
      }
      const approval = approvalFrom(result)
      entry.approval = approval
      entry.status = 'APPROVED'
      persist(journal)
      if (approval.numero !== entry.expectedNumber || approval.punto !== 7 || approval.tipo !== expectedType || !/^\d{14}$/.test(approval.cae) || approval.errores.length) {
        entry.status = 'INVALID_APPROVAL'; persist(journal)
        throw new Error(`La autorizacion ${invoice.sequence} no coincide con la identidad esperada. Revisar el journal.`)
      }
    }
    await save(invoice, entry.approval, journal)
    await ledger(invoice, entry.approval)
    entry.status = 'SAVED'; entry.savedAt = new Date().toISOString()
    persist(journal)
    progress(invoice, entry.approval)
  }
  return journal
}

function exportAuthorized(plan, journal) {
  const invoices = plan.invoices.map(invoice => {
    const entry = journal.entries.find(value => value.sequence === invoice.sequence)
    assert.equal(entry?.status, 'SAVED')
    const h = plan.header
    return { ...invoice, tipo_comprobante: 'FB', prefijo: 7, numero: entry.approval.numero, fecha_operacion: plan.fiscalDate, cod_cliente: invoice.cliente, nro_lugar_entrega: invoice.punto, remitos_facturados: invoice.remitosFacturados, cae: entry.approval.cae, fecha_vencimiento_cae: entry.approval.vence, razon_social: h.razon_social, dom_fiscal1: h.dom_fiscal1, cuit: h.cuit, categoria: h.categoria,
      items: [{ orden: 1, cod_item: 1, cantidad: invoice.cantidad, precio: 8500, importe: invoice.total, denominacion: 'CONTENIDO X 20L' }, { orden: 2, cod_item: null, cantidad: 1, precio: 0, importe: 0, denominacion: invoice.periodoDetalle }] }
  })
  atomicJson(path.join(DIRECTORY, 'authorized-invoices.json'), invoices)
  const header = 'orden;cliente;punto;direccion;dependencia;parte;partes;tipo;prefijo;numero;cantidad_20L;precio_20L;total;fecha;cae;vencimiento_cae;remitos\n'
  const rows = invoices.map(i => [i.sequence, i.cliente, i.punto, i.domicilio, i.observacionesDomicilio, i.orden, i.totalDocumentos, 'FB', 7, i.numero, i.cantidad, 8500, i.total, plan.fiscalDate, i.cae, i.fecha_vencimiento_cae, i.remitos_facturados].map(csv).join(';'))
  fs.writeFileSync(path.join(DIRECTORY, 'facturas-autorizadas.csv'), '\ufeff' + header + rows.join('\n') + '\n')
  return invoices
}

async function main() {
  const mode = process.argv[2]
  if (!['--prepare', '--authorize', '--verify'].includes(mode)) throw new Error('Use --prepare (solo lectura), --authorize o --verify.')
  const runtime = getArcaRuntimeConfig('produccion')
  const sql = new PythonOdbcSqlServer({ database: runtime.sql.database })
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  if (mode === '--prepare') {
    if (fs.existsSync(PLAN_PATH)) throw new Error('Ya existe un plan; no se reemplaza. Use --authorize o --verify.')
    const header = sql.queryJson(`SET NOCOUNT ON;SELECT TOP(1)c.razon_social,CAST(c.cuit AS varchar(20)) AS cuit,c.cod_categoria,c.dom_fiscal1,ci.categoria,ci.tipofactura FROM dbo.Cliente c JOIN dbo.CategoriaIva ci ON ci.cod_categoria=c.cod_categoria WHERE c.cod_cliente=1130 FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES;`)
    assert.equal(header?.tipofactura?.trim(), 'B')
    const approved = JSON.parse(fs.readFileSync(path.join(DIRECTORY, 'approved-preview.json'), 'utf8'))
    const plan = createPlan(approved, header, localDate())
    validateLiveSource(sql, plan, { entries: [] })
    const provider = new ArcaApiProvider({ environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, concepto: 1, fechaHomologacion: plan.fiscalDate, legacyPriceMode: 'gross', includeEmail: false })
    const previews = plan.invoices.map(i => provider.buildAuthorizationPreview(invoiceRecord(plan, i, null)))
    for (const [index, preview] of previews.entries()) {
      assert.equal(preview.warnings.length, 0, preview.warnings.join(' '))
      assert.equal(preview.totals.arcaEstimatedGrossTotal, plan.invoices[index].total)
    }
    const latest = await getUltimoComprobante({ environment: 'produccion', representada: provider.representada, ptoVta: 7, cbteTipo: 6 })
    assert.ok(latest.ok && latest.proximoComprobante > 0, 'No se pudo consultar la serie FB/7 en ARCA.')
    plan.latestAtPreparation = { ultimoComprobante: latest.ultimoComprobante, proximoComprobante: latest.proximoComprobante }
    atomicJson(PLAN_PATH, plan)
    atomicJson(path.join(DIRECTORY, 'fiscal-payload-previews.json'), previews)
    console.log(JSON.stringify({ prepared: true, fiscalDate: plan.fiscalDate, invoices: plan.invoices.length, total: 7318500, points: 51, firstExpectedNumber: latest.proximoComprobante, header: { razon_social: header.razon_social, dom_fiscal1: header.dom_fiscal1, categoria: header.categoria }, planHash: hash(plan) }, null, 2))
    return
  }
  const plan = JSON.parse(fs.readFileSync(PLAN_PATH, 'utf8'))
  const journal = fs.existsSync(JOURNAL_PATH) ? JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8')) : { batch: plan.batch, planHash: hash(plan), entries: [] }
  assert.equal(journal.planHash, hash(plan), 'El plan cambio desde que se inicio el lote.')
  if (mode === '--authorize') {
    assert.equal(plan.fiscalDate, localDate(), 'La fecha fiscal preparada ya no es hoy; revisar antes de continuar.')
    const lockPath = path.join(DIRECTORY, 'authorization.lock')
    const lock = fs.openSync(lockPath, 'wx')
    try {
      fs.writeFileSync(lock, String(process.pid))
      validateLiveSource(sql, plan, journal)
      const provider = new ArcaApiProvider({ environment: 'produccion', representada: process.env.ARCA_REPRESENTADA_CUIT || '20220334857', ptoVta: 7, concepto: 1, fechaHomologacion: plan.fiscalDate, legacyPriceMode: 'gross', includeEmail: false })
      const preflight = new PendingFiscalPreflight({ sql, representada: provider.representada, ptoVta: 7, ptoVtas: [7], concepto: 1 })
      await authorizeBatch({ plan, journal, persist: value => atomicJson(JOURNAL_PATH, value), preflight: async () => {
        const next = await preflight.assertNextFiscalIdentityIsAvailable({ tipo: 'FB', prefijo: 7 })
        const checks = sql.queryJson(`SET NOCOUNT ON;SELECT
          (SELECT COUNT(*) FROM dbo.Cobros WHERE LTRIM(RTRIM(tipo_comprobante_cobro))='FB' AND prefijo_recibo=7 AND numero_recibo=${next.proximoComprobante}) AS cobros,
          (SELECT COUNT(*) FROM dbo.Talonario WHERE LTRIM(RTRIM(tipo_comprobante))='FB' AND prefijo=7) AS talonarios
          FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;`)
        assert.equal(Number(checks.cobros), 0, 'El proximo numero FB/7 ya esta usado por un Cobro.')
        assert.equal(Number(checks.talonarios), 1, 'No hay una unica serie FB/7 en Talonario.')
        return next
      }, buildPreview: (invoice, number) => provider.buildAuthorizationPreview(invoiceRecord(plan, invoice, number)), post: postFactura, save: (invoice, approval, state) => saveAuthorized(sql, plan, invoice, approval, state), ledger: (invoice, approval) => appendLedger(plan, invoice, approval), progress: (invoice, approval) => console.log(`${invoice.sequence}/59 SAVED FB/7-${approval.numero} cliente ${invoice.cliente}/${invoice.punto} parte ${invoice.orden}/${invoice.totalDocumentos} total ${invoice.total}`) })
    } finally { fs.closeSync(lock); fs.unlinkSync(lockPath) }
  }
  for (const invoice of plan.invoices) {
    const entry = journal.entries.find(value => value.sequence === invoice.sequence)
    assert.equal(entry?.status, 'SAVED', `Factura ${invoice.sequence} incompleta.`)
    assert.ok(verifySaved(sql, plan, invoice, entry.approval))
  }
  const invoices = exportAuthorized(plan, journal)
  console.log(JSON.stringify({ verified: true, authorized: invoices.length, total: invoices.reduce((sum, invoice) => sum + invoice.total, 0), firstNumber: invoices[0].numero, lastNumber: invoices.at(-1).numero, points: new Set(invoices.map(i => i.punto)).size }, null, 2))
}

module.exports = { createPlan, authorizeBatch, parsedRemitos, invoiceRecord, approvalFrom, atomicJson, localDate, validateLiveSource, saveAuthorized, verifySaved, appendLedger }
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
