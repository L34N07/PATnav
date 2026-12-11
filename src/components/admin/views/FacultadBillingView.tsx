import React, { useMemo, useState } from "react"
import type { FacultadBillingCandidate, FacultadBillingPreviewResult } from "../../../global"
import "./FacultadBillingView.css"

const formatMoney = (value: number) => new Intl.NumberFormat("es-AR", {
  style: "currency", currency: "ARS", minimumFractionDigits: 2, maximumFractionDigits: 2
}).format(value)

const currentMonth = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`
}

const formatMonth = (value: string) => new Intl.DateTimeFormat("es-AR", {
  month: "long", year: "numeric", timeZone: "UTC"
}).format(new Date(`${value.slice(0, 7)}-01T00:00:00Z`))

const formatRange = (from: string, to: string) => from === to
  ? formatMonth(from)
  : `${formatMonth(from)} a ${formatMonth(to)}`

const formatDate = (value: string) => value.slice(0, 10).split("-").reverse().join("/")
const candidateKey = (candidate: FacultadBillingCandidate) => `${candidate.cliente}/${candidate.punto}`
const FILTERS = [
  { key: "listo", label: "Listos para facturar" },
  { key: "revisar", label: "Requieren revisión" },
  { key: "omitido", label: "No superan el mínimo" },
  { key: "todos", label: "Todos los puntos" }
] as const

type Filter = typeof FILTERS[number]["key"]
type Settings = { periodoDesde: string; periodoHasta: string; precio20: string; minimoFactura: string; topeFactura: string }
type Props = { onShowAbonos: () => void; onShowCuentaCorriente: () => void }

function RemitosTable({ remitos, price }: { remitos: FacultadBillingCandidate["remitos"]; price: number }) {
  return <div className="facultad-billing-remitos-wrap">
    <table className="facultad-billing-remitos">
      <thead><tr><th scope="col">Remito</th><th scope="col">Fecha de entrega</th><th scope="col">Bidones de 20 L</th><th scope="col">Importe</th></tr></thead>
      <tbody>{remitos.map(remito => <tr key={`${remito.prefijo}/${remito.numero}`}>
        <td>RR {remito.prefijo}-{remito.numero}</td><td>{formatDate(remito.fecha)}</td>
        <td>{remito.contenidos20}</td><td>{formatMoney(Math.round(remito.contenidos20 * price * 100) / 100)}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

export default function FacultadBillingView({ onShowAbonos, onShowCuentaCorriente }: Props) {
  const [settings, setSettings] = useState<Settings>(() => {
    const month = currentMonth()
    return { periodoDesde: month, periodoHasta: month, precio20: "7500", minimoFactura: "150000", topeFactura: "320000" }
  })
  const [preview, setPreview] = useState<FacultadBillingPreviewResult | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<Filter>("listo")
  const [search, setSearch] = useState("")
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const candidates = preview?.candidatos ?? []
  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("es-AR")
    return candidates.filter(candidate => (filter === "todos" || candidate.estado === filter)
      && `${candidate.cliente}/${candidate.punto} ${candidate.razonSocial} ${candidate.domicilio} ${candidate.observacionesDomicilio}`.toLocaleLowerCase("es-AR").includes(query))
  }, [candidates, filter, search])

  const updateSetting = (key: keyof Settings, value: string) => {
    setSettings(current => ({ ...current, [key]: value }))
    setPreview(null)
    setExpanded(new Set())
    setErrorMessage(null)
  }

  const loadPreview = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setErrorMessage(null)
    setPreview(null)
    if (settings.periodoDesde > settings.periodoHasta) {
      setErrorMessage("El mes desde debe ser anterior o igual al mes hasta.")
      return
    }
    if (Number(settings.topeFactura) < Number(settings.precio20)) {
      setErrorMessage("El tope por factura debe permitir al menos un bidón de 20 L.")
      return
    }
    if (!window.electronAPI?.previewFacultadBilling) {
      setErrorMessage("Servicio de Facultad no disponible.")
      return
    }
    setLoading(true)
    setExpanded(new Set())
    setFilter("listo")
    setSearch("")
    try {
      const result = await window.electronAPI.previewFacultadBilling({ environment: "produccion", ...settings })
      if (result?.error) throw new Error(result.details || result.error)
      setPreview(result)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo calcular la vista previa de Facultad.")
    } finally {
      setLoading(false)
    }
  }

  const toggleExpanded = (key: string) => setExpanded(current => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const summary = preview?.resumen
  const range = preview ? formatRange(preview.periodoDesde!, preview.periodoHasta!) : ""

  return (
    <div className="content facultad-billing-page">
      <main className="facultad-billing-main">
        <nav className="abonos-mode-tabs" aria-label="Tipo de facturación">
          <button type="button" onClick={onShowAbonos}>Abonos</button>
          <button type="button" onClick={onShowCuentaCorriente}>Cuentas corrientes</button>
          <button className="abonos-mode-tabs--active" type="button" aria-current="page">Facultad</button>
        </nav>

        <header className="facultad-billing-heading">
          <div><h1>Facturación de Facultad</h1><p>Clientes 1130 y 2604. Esta vista previa no emite ni guarda facturas, ni envía datos a ARCA.</p></div>
          <span className="facultad-billing-preview-badge">Solo vista previa</span>
        </header>

        <form className="facultad-billing-settings" onSubmit={loadPreview}>
          <h2><span className="facultad-billing-section-number">1</span> Definí el período y los importes</h2>
          <fieldset disabled={loading}>
            <legend className="facultad-billing-sr-only">Configuración de la vista previa</legend>
            <div className="facultad-billing-fields">
              <label>Desde el mes<input type="month" required value={settings.periodoDesde} max={settings.periodoHasta || undefined} onChange={event => updateSetting("periodoDesde", event.target.value)} /><small>Primer mes incluido</small></label>
              <label>Hasta el mes<input type="month" required value={settings.periodoHasta} min={settings.periodoDesde || undefined} onChange={event => updateSetting("periodoHasta", event.target.value)} /><small>Último mes incluido</small></label>
              <label>Precio por bidón de 20 L<div className="facultad-billing-money-input"><span aria-hidden="true">$</span><input type="number" min="0.01" step="0.01" required value={settings.precio20} onChange={event => updateSetting("precio20", event.target.value)} /></div><small>Se aplica a todos los meses</small></label>
              <label>Mínimo por punto<div className="facultad-billing-money-input"><span aria-hidden="true">$</span><input type="number" min="0" step="0.01" required value={settings.minimoFactura} onChange={event => updateSetting("minimoFactura", event.target.value)} /></div><small>El total debe superar este importe</small></label>
              <label>Tope por factura<div className="facultad-billing-money-input"><span aria-hidden="true">$</span><input type="number" min="0.01" step="0.01" required value={settings.topeFactura} onChange={event => updateSetting("topeFactura", event.target.value)} /></div><small>Divide el total en varias facturas</small></label>
            </div>
            <div className="facultad-billing-form-footer">
              <p>Se suman los remitos de todos los meses elegidos <strong>por punto de entrega</strong> y luego se aplica el mínimo.</p>
              <button className="facultad-billing-primary" type="submit">{loading ? "Calculando…" : preview ? "Recalcular vista previa" : "Calcular vista previa"}</button>
            </div>
          </fieldset>
          {errorMessage && <p className="facultad-billing-error" role="alert">{errorMessage}</p>}
        </form>

        <section className="facultad-billing-results" aria-labelledby="facultad-results-title" aria-busy={loading}>
          <div className="facultad-billing-results-heading">
            <h2 id="facultad-results-title"><span className="facultad-billing-section-number">2</span> Revisá a quién y cuánto</h2>
            {preview && <p className="facultad-billing-range">{range} · meses completos, inclusive</p>}
          </div>
          {!preview ? <div className="facultad-billing-empty" role="status">
            <strong>{loading ? "Buscando remitos y calculando importes…" : "Tu vista previa aparecerá acá"}</strong>
            <p>{loading ? "Se agrupan las entregas por cliente y punto dentro del período elegido." : "Elegí el período, ajustá los importes y presioná «Calcular vista previa»."}</p>
          </div> : <>
            <div className="facultad-billing-totals" aria-label="Totales de los puntos listos">
              <div className="facultad-billing-total-main"><span>Total listo para facturar</span><strong>{formatMoney(summary?.total ?? 0)}</strong><small>Excluye los puntos a revisar y los que no superan el mínimo</small></div>
              <div><span>Puntos listos</span><strong>{summary?.listos ?? 0}</strong><small>de {summary?.puntosConRR ?? 0} puntos con remitos</small></div>
              <div><span>Facturas previstas</span><strong>{summary?.comprobantesDivididos ?? 0}</strong><small>Factura B · punto de venta 7 · hasta {formatMoney(preview.topeFactura ?? 0)} cada una</small></div>
            </div>
            <div className="facultad-billing-applied">Cálculo aplicado: bidones de 20 L × <strong>{formatMoney(preview.precio20 ?? 0)}</strong>. Se incluyen puntos con total <strong>mayor a {formatMoney(preview.minimoFactura ?? 0)}</strong>.</div>
            <div className="facultad-billing-table-tools">
              <div className="facultad-billing-filters" role="group" aria-label="Filtrar puntos por estado">{FILTERS.map(option => {
                const count = option.key === "todos" ? candidates.length : candidates.filter(candidate => candidate.estado === option.key).length
                return <button key={option.key} type="button" aria-pressed={filter === option.key} onClick={() => setFilter(option.key)}>{option.label}<span>{count}</span></button>
              })}</div>
              <input className="facultad-billing-search" type="search" aria-label="Buscar cliente, punto o domicilio" placeholder="Buscar cliente, punto o domicilio" value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            <div className="facultad-billing-table-wrap">
              <table className="facultad-billing-table">
                <caption className="facultad-billing-sr-only">Detalle por punto de entrega para {range}. Los importes de puntos excluidos no forman parte del total listo para facturar.</caption>
                <thead><tr><th scope="col">Cliente / destinatario</th><th scope="col">Punto de entrega</th><th scope="col">Consumo</th><th scope="col">Importe calculado</th><th scope="col">Facturas previstas</th><th scope="col">Estado / motivo</th><th scope="col">Detalle</th></tr></thead>
                <tbody>{visible.length ? visible.map(candidate => {
                  const key = candidateKey(candidate)
                  const isExpanded = expanded.has(key)
                  const detailId = `facultad-detail-${candidate.cliente}-${candidate.punto}`
                  const ready = candidate.estado === "listo"
                  return <React.Fragment key={key}>
                    <tr>
                      <td><strong>{candidate.razonSocial}</strong><small>Cliente {candidate.cliente}</small></td>
                      <td><strong>Punto {candidate.punto}</strong>{candidate.domicilio && <small>{candidate.domicilio}</small>}{candidate.observacionesDomicilio && <small>{candidate.observacionesDomicilio}</small>}</td>
                      <td><strong>{candidate.contenidos20} bidones de 20 L</strong><small>{candidate.remitosCantidad} remitos{candidate.contenidos10 > 0 ? ` · ${candidate.contenidos10} de 10 L sin incluir` : ""}</small></td>
                      <td className="facultad-billing-amount"><strong>{formatMoney(candidate.total)}</strong>{!ready && <small>No incluido en el total</small>}</td>
                      <td>{candidate.divisiones.length ? <><strong>{candidate.divisiones.length} {candidate.divisiones.length === 1 ? "factura" : "facturas"}</strong><small>{ready ? "FB · punto de venta 7" : "División a revisar"}</small></> : "—"}</td>
                      <td><span className={`facultad-billing-status facultad-billing-status--${candidate.estado}`}>{ready ? "Listo para facturar" : candidate.estado === "omitido" ? "Bajo el mínimo o igual" : "Requiere revisión"}</span>{candidate.warnings.length > 0 && <ul className="facultad-billing-warnings">{candidate.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}</td>
                      <td><button className="facultad-billing-detail-button" type="button" aria-expanded={isExpanded} aria-controls={isExpanded ? detailId : undefined} aria-label={`${isExpanded ? "Ocultar" : "Ver"} detalle del cliente ${candidate.cliente}, punto ${candidate.punto}`} onClick={() => toggleExpanded(key)}>{isExpanded ? "Ocultar" : "Ver detalle"}<span aria-hidden="true">{isExpanded ? "−" : "+"}</span></button></td>
                    </tr>
                    {isExpanded && <tr className="facultad-billing-detail-row"><td colSpan={7}><div id={detailId} className="facultad-billing-detail">
                      <h3>Cliente {candidate.cliente} · Punto {candidate.punto} · {range}</h3>
                      <p>{ready ? "Propuesta de facturas. Cada parte incluye los remitos y las cantidades que la componen." : "Este punto está excluido del total listo para facturar. Revisá los motivos indicados arriba."} Cada remito se incluye completo en una sola factura.</p>
                      {candidate.divisiones.length ? candidate.divisiones.map(part => <section key={part.orden} className="facultad-billing-invoice">
                        <div className="facultad-billing-invoice-heading"><div><h4>Factura propuesta {part.orden} de {part.totalDocumentos}</h4><p>{part.periodoDetalle}</p></div><div className="facultad-billing-invoice-total"><strong>{formatMoney(part.total)}</strong><small>{part.cantidad} × {formatMoney(preview.precio20 ?? 0)}</small></div></div>
                        <RemitosTable remitos={part.remitos} price={preview.precio20 ?? 0} />
                      </section>) : <RemitosTable remitos={candidate.remitos} price={preview.precio20 ?? 0} />}
                    </div></td></tr>}
                  </React.Fragment>
                }) : <tr><td colSpan={7}><div className="facultad-billing-empty" role="status"><strong>{search ? "No hay coincidencias para esta búsqueda" : filter === "listo" ? "No hay puntos listos para facturar" : "No hay puntos en este grupo"}</strong><p>{candidates.length ? "Consultá los otros estados o ajustá el período y los importes para volver a calcular." : "No se encontraron remitos con bidones de 20 L o 10 L para los clientes 1130 y 2604 en este período."}</p></div></td></tr>}</tbody>
              </table>
            </div>
            <p className="facultad-billing-footnote">Mostrando {visible.length} de {candidates.length} puntos analizados. Las facturas propuestas todavía no tienen número ni CAE.</p>
          </>}
        </section>
      </main>
    </div>
  )
}
