import React, { useCallback, useMemo, useState } from "react"
import type { FacultadBillingCandidate, FacultadBillingPreviewResult } from "../../../global"
import { useAutoDismissMessage } from "../../../hooks/useAutoDismissMessage"
import StatusToasts from "../../StatusToasts"

const SUCCESS_MESSAGE_DURATION_MS = 2500
const ERROR_MESSAGE_DURATION_MS = 4500

const formatMoney = (value: unknown) => new Intl.NumberFormat("es-AR", {
  style: "currency", currency: "ARS", minimumFractionDigits: 2, maximumFractionDigits: 2
}).format(Number(value || 0))

type Props = {
  onShowAbonos: () => void
  onShowCuentaCorriente: () => void
}

export default function FacultadBillingView({ onShowAbonos, onShowCuentaCorriente }: Props) {
  const electronAPI = window.electronAPI
  const [periodo, setPeriodo] = useState("2026-04")
  const [precio20, setPrecio20] = useState("7500")
  const [topeFactura, setTopeFactura] = useState("320000")
  const [preview, setPreview] = useState<FacultadBillingPreviewResult | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useAutoDismissMessage(statusMessage, setStatusMessage, SUCCESS_MESSAGE_DURATION_MS)
  useAutoDismissMessage(errorMessage, setErrorMessage, ERROR_MESSAGE_DURATION_MS)

  const candidates = preview?.candidatos ?? []
  const ready = useMemo(() => candidates.filter(candidate => candidate.estado === "listo"), [candidates])

  const loadPreview = useCallback(async () => {
    if (!electronAPI?.previewFacultadBilling) {
      setErrorMessage("Servicio de Facultad no disponible.")
      return
    }
    setLoading(true)
    setPreview(null)
    setExpanded(new Set())
    setStatusMessage(null)
    setErrorMessage(null)
    try {
      const result = await electronAPI.previewFacultadBilling({
        environment: "produccion",
        periodo,
        precio20,
        topeFactura
      })
      if (result?.error) throw new Error(result.details || result.error)
      setPreview(result)
      setStatusMessage(`${result.resumen?.comprobantesDivididos || 0} comprobantes preparados para revision.`)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo previsualizar Facultad.")
    } finally {
      setLoading(false)
    }
  }, [electronAPI, periodo, precio20, topeFactura])

  const candidateKey = (candidate: FacultadBillingCandidate) => `${candidate.cliente}/${candidate.punto}`
  const toggleExpanded = (candidate: FacultadBillingCandidate) => {
    const key = candidateKey(candidate)
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="content abonos-layout">
      <StatusToasts statusMessage={statusMessage} errorMessage={errorMessage} />
      <main className="abonos-main">
        <div className="abonos-mode-tabs" role="tablist" aria-label="Tipo de facturacion">
          <button type="button" onClick={onShowAbonos}>Abonos</button>
          <button type="button" onClick={onShowCuentaCorriente}>Cuentas corrientes</button>
          <button className="abonos-mode-tabs--active" type="button" aria-selected="true">Facultad</button>
        </div>

        <div className="abonos-toolbar facultad-billing-toolbar">
          <label className="abonos-field"><span>Periodo</span><input type="month" value={periodo} onChange={event => setPeriodo(event.target.value)} aria-label="Periodo Facultad" /></label>
          <label className="abonos-field"><span>Precio x20</span><input inputMode="decimal" value={precio20} onChange={event => setPrecio20(event.target.value)} aria-label="Precio por contenido x20" /></label>
          <label className="abonos-field"><span>Tope por factura</span><input inputMode="decimal" value={topeFactura} onChange={event => setTopeFactura(event.target.value)} aria-label="Tope por factura" /></label>
          <button className="fetch-button abonos-primary-action" type="button" onClick={loadPreview} disabled={loading}>{loading ? "Dividiendo..." : "Previsualizar division"}</button>
        </div>

        <section className="abonos-summary-grid" aria-label="Resumen de Facultad">
          <div className="abonos-metric abonos-metric--primary"><span>Puntos con RR</span><strong>{preview?.resumen?.puntosConRR || 0}</strong><small>1130 y 2604</small></div>
          <div className="abonos-metric abonos-metric--ready"><span>Listos</span><strong>{preview?.resumen?.listos || 0}</strong><small>FB/7 previsto</small></div>
          <div className="abonos-metric"><span>Comprobantes</span><strong>{preview?.resumen?.comprobantesDivididos || 0}</strong><small>Luego del tope</small></div>
          <div className="abonos-metric"><span>Total</span><strong>{formatMoney(preview?.resumen?.total)}</strong><small>Solo puntos sobre minimo</small></div>
          <div className="abonos-metric"><span>Revisar</span><strong>{preview?.resumen?.revisar || 0}</strong><small>Se excluyen de ARCA</small></div>
          <div className="abonos-metric"><span>Fuera de minimo</span><strong>{preview?.resumen?.omitidosPorMinimo || 0}</strong><small>Hasta $150.000</small></div>
        </section>

        <section className="facultad-billing-flow" aria-label="Flujo de Facultad">
          <div className={`facultad-billing-step${preview ? " facultad-billing-step--active" : ""}`}><strong>1. Division</strong><span>Preview de RR y tope</span></div>
          <div className="facultad-billing-step"><strong>2. ARCA</strong><span>Se habilita despues de validar</span></div>
          <div className="facultad-billing-step"><strong>3. PDF</strong><span>Se genera solo con CAE aprobado</span></div>
        </section>

        <div className="abonos-table-wrap">
          <div className="abonos-table-caption">
            {preview ? `${ready.length} punto(s) listos. Desplegue una fila para revisar cada comprobante.` : "El preview no llama a ARCA ni escribe en NAVIERA."}
          </div>
          <table className="abonos-table facultad-billing-table">
            <thead><tr><th>Cliente</th><th>Punto</th><th>Razon social</th><th>Tipo previsto</th><th>RR</th><th>x20</th><th>Total origen</th><th>Partes</th><th>Estado</th></tr></thead>
            <tbody>{candidates.length ? candidates.flatMap(candidate => {
              const key = candidateKey(candidate)
              const isExpanded = expanded.has(key)
              const mainRow = <tr key={key} className={`facultad-billing-row${candidate.estado !== "listo" ? " abonos-table-row--error" : ""}`} onClick={() => toggleExpanded(candidate)}>
                <td>{candidate.cliente}</td><td>{candidate.punto}</td><td>{candidate.razonSocial}</td><td>{candidate.tipo}{candidate.prefijoPrevisto ? `/${candidate.prefijoPrevisto}` : ""}</td><td>{candidate.remitosCantidad}</td><td>{candidate.contenidos20}</td><td>{formatMoney(candidate.total)}</td><td>{candidate.divisiones.length}</td><td><button className="cc-expand-button" type="button" onClick={event => { event.stopPropagation(); toggleExpanded(candidate) }}>{isExpanded ? "Ocultar" : "Ver division"}</button></td>
              </tr>
              const detailRows = !isExpanded ? [] : candidate.divisiones.map(part => <tr className="facultad-billing-part" key={`${key}-${part.orden}`}><td colSpan={2}>Parte {part.orden}/{part.totalDocumentos}</td><td colSpan={2}>{part.periodoDetalle}</td><td colSpan={2}>{part.remitosFacturados}</td><td>{part.cantidad} x20</td><td>{formatMoney(part.total)}</td><td>{candidate.warnings.length ? candidate.warnings.join(" ") : "Pendiente de ARCA"}</td></tr>)
              return [mainRow, ...detailRows]
            }) : <tr><td colSpan={9}>Sin puntos de Facultad para este periodo.</td></tr>}</tbody>
          </table>
        </div>
      </main>
      <aside className="sidebar loan-actions abonos-actions">
        <div className="abonos-side-summary">
          <span>Ambiente</span><strong>{preview?.environment || "produccion"}</strong>
          <span>Clientes</span><strong>1130, 2604</strong>
          <span>ARCA</span><strong>no consultado</strong>
          <span>DB</span><strong>solo preview</strong>
          <span>PDF</span><strong>pendiente de CAE</strong>
        </div>
      </aside>
    </div>
  )
}
