import React, { useCallback, useEffect, useMemo, useState } from "react"
import type { InvoiceEmailCandidate, InvoiceEmailLogEntry, InvoiceEmailRegisterEntry } from "../../../global"
import StatusToasts from "../../StatusToasts"
import { useAutoDismissMessage } from "../../../hooks/useAutoDismissMessage"

const money = (value: unknown) => new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(Number(value) || 0)
const timestamp = (value: string | null | undefined) => value ? new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value)) : "-"
const invoiceKey = (entry: Pick<InvoiceEmailCandidate, "tipo" | "prefijo" | "numero">) => `${entry.tipo}/${entry.prefijo}-${entry.numero}`
const emailStatus = (status: string | null | undefined) => String(status || "pending").trim().toLowerCase()
const emailStatusLabel = (status: string | null | undefined) => ({ delivered: "Entregado", sent: "Enviado", pending: "En proceso", failed: "Error", not_sent: "No enviado" }[emailStatus(status)] || status || "En proceso")

export default function InvoiceEmailView({ onShowAbonos, onShowCc, onShowFacultad }: { onShowAbonos: () => void; onShowCc: () => void; onShowFacultad: () => void }) {
  const electronAPI = window.electronAPI
  const [records, setRecords] = useState<InvoiceEmailRegisterEntry[]>([])
  const [registerTotal, setRegisterTotal] = useState(0)
  const [registerPage, setRegisterPage] = useState(1)
  const [registerPages, setRegisterPages] = useState(1)
  const [pageSize, setPageSize] = useState<50 | 100>(50)
  const [fechaDesde, setFechaDesde] = useState("")
  const [fechaHasta, setFechaHasta] = useState("")
  const [candidates, setCandidates] = useState<InvoiceEmailCandidate[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [detail, setDetail] = useState<InvoiceEmailRegisterEntry | null>(null)
  const [billDetail, setBillDetail] = useState<Record<string, unknown> | null>(null)
  const [types, setTypes] = useState<string[]>(["FA", "FB"])
  const [prefixes, setPrefixes] = useState<number[]>([7, 8])
  const [numeroDesde, setNumeroDesde] = useState("")
  const [numeroHasta, setNumeroHasta] = useState("")
  const [clientes, setClientes] = useState("")
  const [overrideEmail, setOverrideEmail] = useState("")
  const [historyQuery, setHistoryQuery] = useState("")
  const [historyStatus, setHistoryStatus] = useState("all")
  const [resendOpen, setResendOpen] = useState(false)
  const [loading, setLoading] = useState("")
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useAutoDismissMessage(statusMessage, setStatusMessage, 3000)
  useAutoDismissMessage(errorMessage, setErrorMessage, 5000)

  const loadRegister = useCallback(async () => {
    if (!electronAPI?.emailInvoiceRegister) return
    setLoading("log")
    try {
      const response = await electronAPI.emailInvoiceRegister({ fechaDesde, fechaHasta, page: registerPage, pageSize })
      if (response.error) throw new Error(response.details || response.error)
      setRecords(response.entries || [])
      setRegisterTotal(Number(response.total || 0))
      setRegisterPages(Number(response.totalPages || 1))
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo leer el registro de envíos.")
    } finally { setLoading("") }
  }, [electronAPI, fechaDesde, fechaHasta, pageSize, registerPage])

  useEffect(() => { void loadRegister() }, [loadRegister])

  const search = async () => {
    if (!electronAPI?.emailInvoiceCandidates) return setErrorMessage("Servicio de emails no disponible.")
    setLoading("search")
    setErrorMessage(null)
    try {
      const response = await electronAPI.emailInvoiceCandidates({ types, prefixes, numeroDesde, numeroHasta, clientes })
      if (response.error) throw new Error(response.details || response.error)
      setCandidates(response.entries || [])
      setSelected(new Set())
      setStatusMessage(`${response.entries?.length || 0} comprobantes encontrados.`)
    } catch (error) {
      setCandidates([])
      setErrorMessage(error instanceof Error ? error.message : "No se pudieron buscar comprobantes.")
    } finally { setLoading("") }
  }

  const selectedCandidates = useMemo(() => candidates.filter(candidate => selected.has(invoiceKey(candidate))), [candidates, selected])
  const toggle = (candidate: InvoiceEmailCandidate) => setSelected(current => {
    const next = new Set(current); const key = invoiceKey(candidate)
    next.has(key) ? next.delete(key) : next.add(key)
    return next
  })

  const resend = async (documents: Array<Record<string, unknown>>) => {
    if (!documents.length || !electronAPI?.resendInvoiceEmails) return
    setLoading("send")
    setErrorMessage(null)
    try {
      const response = await electronAPI.resendInvoiceEmails({ email: overrideEmail.trim() || undefined, documents })
      if (response.error) throw new Error(response.details || response.error)
      const results = response.results || []
      const failed = results.filter(result => !result.ok)
      setStatusMessage(`${results.length - failed.length} email(s) enviados.${failed.length ? ` ${failed.length} fallaron.` : ""}`)
      if (failed.length) setErrorMessage(String(failed[0].error || "Algunos emails no pudieron enviarse."))
      await loadRegister()
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudieron reenviar los comprobantes.")
    } finally { setLoading("") }
  }

  const refresh = async (entry: InvoiceEmailRegisterEntry) => {
    if (!entry.logId) return setErrorMessage("Este comprobante todavía no tiene ningún envío registrado.")
    if (!electronAPI?.refreshInvoiceEmailStatus) return
    setLoading("refresh")
    try {
      const response = await electronAPI.refreshInvoiceEmailStatus({ ids: [entry.logId] })
      if (response.error) throw new Error(response.details || response.error)
      const updated = response.results?.[0]?.entry as InvoiceEmailLogEntry | undefined
      if (updated) setDetail(current => current?.id === entry.id ? { ...current, ...updated } : current)
      await loadRegister()
      setStatusMessage("Estado de ARCA actualizado.")
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo actualizar el estado.")
    } finally { setLoading("") }
  }

  const refreshPending = async () => {
    const ids = records.filter(entry => entry.logId && emailStatus(entry.estado) === "pending").map(entry => String(entry.logId))
    if (!ids.length) return setStatusMessage("No hay envíos pendientes en esta página.")
    if (!electronAPI?.refreshInvoiceEmailStatus) return
    setLoading("refresh-all")
    try {
      const response = await electronAPI.refreshInvoiceEmailStatus({ ids })
      if (response.error) throw new Error(response.details || response.error)
      const updated = response.results?.filter(result => result.ok).length || 0
      await loadRegister()
      setStatusMessage(`${updated} estado(s) consultados en ARCA.`)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudieron actualizar los estados.")
    } finally { setLoading("") }
  }

  const selectLog = async (entry: InvoiceEmailRegisterEntry) => {
    setDetail(entry)
    setBillDetail(null)
    if (!electronAPI?.emailInvoiceBillDetail) return
    try {
      const response = await electronAPI.emailInvoiceBillDetail(entry)
      if (response.error) throw new Error(response.details || response.error)
      setBillDetail(response.detail || null)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo cargar el detalle del comprobante.")
    }
  }

  const openPdf = async (entry: InvoiceEmailRegisterEntry) => {
    if (!electronAPI?.openInvoiceEmailPdf) return
    setLoading("pdf")
    try {
      const response = await electronAPI.openInvoiceEmailPdf({ entry: entry as unknown as InvoiceEmailLogEntry })
      if (response.error) throw new Error(response.details || response.error)
      if (response.url && !entry.pdfUrl) setDetail({ ...entry, pdfUrl: response.url })
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo abrir el PDF.")
    } finally { setLoading("") }
  }

  const toggleFilter = <T extends string | number>(value: T, current: T[], setCurrent: (next: T[]) => void) => setCurrent(current.includes(value) ? current.filter(item => item !== value) : [...current, value])

  const summary = useMemo(() => records.reduce((totals, entry) => {
    const status = emailStatus(entry.estado)
    if (status === "delivered" || status === "sent") totals.delivered += 1
    else if (status === "failed") totals.failed += 1
    else if (status === "not_sent") totals.notSent += 1
    else totals.pending += 1
    return totals
  }, { delivered: 0, pending: 0, failed: 0, notSent: 0 }), [records])

  const filteredLogs = useMemo(() => {
    const query = historyQuery.trim().toLowerCase()
    return records.filter(entry => {
      const matchesStatus = historyStatus === "all" || emailStatus(entry.estado) === historyStatus
      const text = `${entry.tipo}/${entry.prefijo}-${entry.numero} ${entry.destinatario || ""} ${entry.operation || ""}`.toLowerCase()
      return matchesStatus && (!query || text.includes(query))
    })
  }, [historyQuery, historyStatus, records])

  return <div className="content abonos-layout invoice-email-layout">
    <StatusToasts statusMessage={statusMessage} errorMessage={errorMessage} />
    <main className="abonos-main invoice-email-page">
      <div className="abonos-mode-tabs" role="tablist" aria-label="Tipo de facturacion">
        <button type="button" onClick={onShowAbonos}>Abonos</button><button type="button" onClick={onShowCc}>Cuentas corrientes</button><button type="button" onClick={onShowFacultad}>Facultad</button><button className="abonos-mode-tabs--active" type="button">Emails</button>
      </div>
      <header className="invoice-email-heading">
        <div><h2>Envío de facturas por email</h2><p>Consulte los envíos automáticos, confirme su estado y reenvíe una factura solo cuando sea necesario.</p></div>
        <button type="button" className="fetch-button" onClick={() => void loadRegister()} disabled={Boolean(loading)}>{loading === "log" ? "Actualizando..." : "Actualizar lista"}</button>
      </header>

      <section className="invoice-email-summary" aria-label="Resumen de emails">
        <div><strong>{registerTotal}</strong><span>facturas autorizadas</span></div>
        <div className="invoice-email-summary--delivered"><strong>{summary.delivered}</strong><span>entregados</span></div>
        <div className="invoice-email-summary--pending"><strong>{summary.pending}</strong><span>en proceso</span></div>
        <div className="invoice-email-summary--not-sent"><strong>{summary.notSent}</strong><span>no enviadas</span></div>
      </section>

      <section className="invoice-email-workspace">
        <div className="invoice-email-history">
          <header><div><h3>Registro de facturas y envíos</h3><p>Incluye facturas autorizadas sin email enviado. Seleccione una para ver su detalle o reenviarla.</p></div><button type="button" className="fetch-button" disabled={loading === "refresh-all" || !summary.pending} onClick={() => void refreshPending()}>{loading === "refresh-all" ? "Consultando..." : `Actualizar ${summary.pending} pendientes`}</button></header>
          <div className="invoice-email-history-filters">
            <input value={historyQuery} placeholder="Buscar comprobante o email" onChange={event => setHistoryQuery(event.target.value)} />
            <label><span>Desde</span><input type="date" value={fechaDesde} onChange={event => { setRegisterPage(1); setFechaDesde(event.target.value) }} /></label><label><span>Hasta</span><input type="date" value={fechaHasta} onChange={event => { setRegisterPage(1); setFechaHasta(event.target.value) }} /></label>
            <select value={historyStatus} onChange={event => setHistoryStatus(event.target.value)}><option value="all">Todos los estados</option><option value="delivered">Entregados</option><option value="sent">Enviados</option><option value="pending">En proceso</option><option value="not_sent">No enviadas</option><option value="failed">Con error</option></select>
            <select value={pageSize} onChange={event => { setRegisterPage(1); setPageSize(Number(event.target.value) as 50 | 100) }}><option value={50}>50 por página</option><option value={100}>100 por página</option></select>
          </div>
          <div className="table-wrapper"><table><thead><tr><th>Factura</th><th>Cliente / punto</th><th>Fecha</th><th>Destinatario</th><th>Estado</th></tr></thead><tbody>{filteredLogs.map(entry => <tr key={entry.id} className={detail?.id === entry.id ? "invoice-email-selected" : ""}><td><button type="button" className="invoice-email-row-button" onClick={() => void selectLog(entry)}>{entry.tipo}/{entry.prefijo}-{entry.numero || "-"}</button></td><td>{entry.cod_cliente}/{entry.nro_lugar_entrega} · {entry.razon_social || "-"}</td><td>{entry.occurredAt ? timestamp(entry.occurredAt) : entry.fecha_operacion || "-"}</td><td>{entry.destinatario || "Sin email guardado"}</td><td><span className={`invoice-email-status invoice-email-status--${emailStatus(entry.estado)}`}>{emailStatusLabel(entry.estado)}</span></td></tr>)}{!filteredLogs.length && <tr><td colSpan={5}>No hay facturas que coincidan con este filtro.</td></tr>}</tbody></table></div>
          <footer className="invoice-email-pagination"><span>Página {registerPage} de {registerPages} · {registerTotal} facturas</span><div><button type="button" className="fetch-button" disabled={registerPage <= 1 || Boolean(loading)} onClick={() => setRegisterPage(page => page - 1)}>Anterior</button><button type="button" className="fetch-button" disabled={registerPage >= registerPages || Boolean(loading)} onClick={() => setRegisterPage(page => page + 1)}>Siguiente</button></div></footer>
        </div>
        <aside className="invoice-email-detail"><header><h3>Detalle de factura</h3></header>{detail ? <><dl><dt>Comprobante</dt><dd>{detail.tipo}/{detail.prefijo}-{detail.numero}</dd><dt>Cliente / punto</dt><dd>{detail.cod_cliente}/{detail.nro_lugar_entrega} · {detail.razon_social || "-"}</dd>{billDetail && <><dt>Fecha / total</dt><dd>{String(billDetail.fecha_operacion || "-")} · {money(billDetail.total)}</dd><dt>CAE</dt><dd>{String(billDetail.cae || "-")}</dd></>}<dt>Destinatario</dt><dd>{detail.destinatario || "Sin email guardado"}</dd><dt>Estado</dt><dd><span className={`invoice-email-status invoice-email-status--${emailStatus(detail.estado)}`}>{emailStatusLabel(detail.estado)}</span></dd>{detail.error && <><dt>Error</dt><dd>{detail.error}</dd></>}</dl><div className="invoice-email-detail-actions">{detail.logId && <button type="button" className="fetch-button" disabled={Boolean(loading)} onClick={() => void refresh(detail)}>{loading === "refresh" ? "Consultando..." : "Consultar estado en ARCA"}</button>}<button type="button" className="fetch-button" disabled={Boolean(loading)} onClick={() => void openPdf(detail)}>{loading === "pdf" ? "Abriendo..." : "Abrir factura PDF"}</button><button type="button" className="fetch-button fetch-button--success" disabled={Boolean(loading) || !detail.destinatario} onClick={() => void resend([{ ...detail, email: detail.destinatario }])}>{detail.logId ? "Reenviar a este email" : "Enviar por primera vez"}</button></div></> : <p className="invoice-email-empty-detail">Elija una factura del registro.</p>}</aside>
      </section>

      <section className="invoice-email-resend">
        <header><div><h3>Reenviar varias facturas</h3><p>Busque facturas autorizadas, selecciónelas y envíelas al email del lugar de entrega o a uno alternativo.</p></div><button type="button" className="fetch-button" onClick={() => setResendOpen(open => !open)}>{resendOpen ? "Ocultar" : "Buscar facturas"}</button></header>
        {resendOpen && <><div className="invoice-email-search">
          <div className="invoice-email-filters"><span>Tipos</span>{["FA", "FB"].map(type => <label key={type} className="movimientos-check"><input type="checkbox" checked={types.includes(type)} onChange={() => toggleFilter(type, types, setTypes)} /><span>{type}</span></label>)}<span>Puntos</span>{[7, 8].map(prefix => <label key={prefix} className="movimientos-check"><input type="checkbox" checked={prefixes.includes(prefix)} onChange={() => toggleFilter(prefix, prefixes, setPrefixes)} /><span>{prefix}</span></label>)}</div>
          <label className="abonos-field"><span>Nro. desde</span><input inputMode="numeric" value={numeroDesde} onChange={event => setNumeroDesde(event.target.value.replace(/\D/g, ""))} /></label><label className="abonos-field"><span>Nro. hasta</span><input inputMode="numeric" value={numeroHasta} onChange={event => setNumeroHasta(event.target.value.replace(/\D/g, ""))} /></label><label className="abonos-field invoice-email-clients"><span>Clientes</span><input value={clientes} placeholder="Ej.: 104, 1130" onChange={event => setClientes(event.target.value)} /></label><button type="button" className="fetch-button fetch-button--success" disabled={loading === "search" || !types.length || !prefixes.length} onClick={() => void search()}>{loading === "search" ? "Buscando..." : "Buscar"}</button>
        </div>
        {candidates.length > 0 && <div className="invoice-email-list"><header><h3>Facturas encontradas</h3><span>{selectedCandidates.length} seleccionadas</span></header><div className="table-wrapper"><table><thead><tr><th /><th>Comprobante</th><th>Cliente / punto</th><th>Fecha</th><th>Total</th><th>Email actual</th></tr></thead><tbody>{candidates.map(candidate => <tr key={invoiceKey(candidate)}><td><input aria-label={`Seleccionar ${invoiceKey(candidate)}`} type="checkbox" checked={selected.has(invoiceKey(candidate))} onChange={() => toggle(candidate)} /></td><td>{invoiceKey(candidate)}</td><td>{candidate.cod_cliente}/{candidate.nro_lugar_entrega} · {candidate.razon_social || "-"}</td><td>{candidate.fecha_operacion || "-"}</td><td>{money(candidate.total)}</td><td>{candidate.email_lugar_entrega || "Sin email"}</td></tr>)}</tbody></table></div><footer><label className="abonos-field invoice-email-override"><span>Email alternativo</span><input type="email" value={overrideEmail} placeholder="Opcional: reemplaza todos los destinos" onChange={event => setOverrideEmail(event.target.value)} /></label><button type="button" className="fetch-button fetch-button--success" disabled={!selectedCandidates.length || Boolean(loading)} onClick={() => void resend(selectedCandidates.map(candidate => ({ ...candidate, email: candidate.email_lugar_entrega })))}>{loading === "send" ? "Enviando..." : `Reenviar ${selectedCandidates.length} factura(s)`}</button></footer></div>}
        </>}
      </section>
    </main>
  </div>
}
