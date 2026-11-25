import React, { useCallback, useEffect, useMemo, useState } from "react"
import type {
  ApplyTransferPaymentResult,
  AssignTransferenciaAccountResult,
  CobroVentaSearchResult,
  CobroComprobanteCheckResult,
  TransferAddressCandidate,
  TransferAddressCandidatesResult,
  TransferVentaAddressResult,
  TransferVentaResult,
  TransferVentasResult,
  UnidentifiedTransferenciaResult,
  UnidentifiedTransferenciasResult
} from "../../../global"
import { useAutoDismissMessage } from "../../../hooks/useAutoDismissMessage"
import StatusToasts from "../../StatusToasts"

const STATUS_DURATION_MS = 4000
const MAX_SUGGESTIONS = 12
const COMPROBANTE_TYPES = ["FA", "FB", "RR", "CI"] as const

const normalizeSearchText = (value: unknown) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "")

const toDisplayValue = (value: unknown) => {
  if (value === null || value === undefined) {
    return ""
  }
  return String(value).trim()
}

const formatAmount = (value: string) => {
  const amount = Number(value)
  return Number.isFinite(amount)
    ? new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(amount)
    : value
}

const parseRetencionesInput = (value: string) => {
  const raw = value.trim().replace(/\s/g, "")
  const normalized = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw
  const amount = Number(normalized)
  return Number.isFinite(amount) && amount >= 0 ? amount : 0
}

const sanitizeDecimalInput = (value: string) => {
  const raw = value.replace(/[^0-9.,]/g, "")
  const separatorIndex = Math.max(raw.lastIndexOf(","), raw.lastIndexOf("."))
  if (separatorIndex < 0) return raw
  const integer = raw.slice(0, separatorIndex).replace(/[.,]/g, "")
  const decimal = raw.slice(separatorIndex + 1).replace(/[.,]/g, "")
  return `${integer || "0"}${raw[separatorIndex]}${decimal}`
}

const initialRetencionesInput = (value: unknown) => {
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? String(amount) : "0"
}

const formatDate = (transfer: UnidentifiedTransferenciaResult) =>
  transfer.fecha_display || toDisplayValue(transfer.fecha).replace("T", " ")

const formatOperationDate = (value: unknown) => {
  const text = toDisplayValue(value)
  if (!text) {
    return "-"
  }

  const date = new Date(text)
  if (Number.isNaN(date.getTime())) {
    return text.replace("T", " ")
  }

  return new Intl.DateTimeFormat("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(date)
}

const todayIso = () => {
  const date = new Date()
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

const buildVentaLabel = (venta: TransferVentaResult) =>
  [
    toDisplayValue(venta.tipo_comprobante),
    toDisplayValue(venta.prefijo),
    toDisplayValue(venta.numero)
  ]
    .filter(Boolean)
    .join(" ")

type SelectedComprobante = {
  tipoComprobante: string
  prefijo: string
  numero: string
}

type SelectedReceipt = {
  comprobante: SelectedComprobante
  codCliente: string | number
  nroLugarEntrega: string | number
  sourceVentaKey: string
}

type PendingReceiptReplacement = {
  clientKey: string
  venta: TransferVentaResult
  originalLabel: string
}

const buildComprobanteLabel = (comprobante: SelectedComprobante | null) =>
  comprobante
    ? [comprobante.tipoComprobante, comprobante.prefijo, comprobante.numero]
        .map(toDisplayValue)
        .filter(Boolean)
        .join(" ")
    : ""

const comprobanteFromVenta = (venta: TransferVentaResult): SelectedComprobante => ({
  tipoComprobante: toDisplayValue(venta.tipo_comprobante).toUpperCase(),
  prefijo: toDisplayValue(venta.prefijo),
  numero: toDisplayValue(venta.numero)
})

const isVentaBlocked = (venta: TransferVentaResult) =>
  Boolean(toDisplayValue(venta.mcampo_control).trim())

const isCreditNote = (venta: Pick<TransferVentaResult, "tipo_comprobante">) =>
  ["NA", "NB", "NC"].includes(toDisplayValue(venta.tipo_comprobante).toUpperCase())

const getVentaKey = (venta: TransferVentaResult) =>
  `${toDisplayValue(venta.tipo_comprobante)}-${toDisplayValue(venta.prefijo)}-${toDisplayValue(venta.numero)}`

const getClientKey = (codCliente: unknown, nroLugarEntrega: unknown) =>
  `${toDisplayValue(codCliente)}-${toDisplayValue(nroLugarEntrega)}`

const getVentaClientKey = (venta: TransferVentaResult) =>
  getClientKey(venta.cod_cliente, venta.nro_lugar_entrega)

const getVentaDebt = (venta: TransferVentaResult) => {
  const debt = Number(venta.deuda ?? venta.monto)
  return Number.isFinite(debt) ? debt : 0
}

const buildAddressLabel = (candidate: TransferAddressCandidate) => {
  const address = toDisplayValue(candidate.direccion)
  if (address) {
    return address
  }

  return [
    candidate.calle,
    candidate.numeropuerta,
    candidate.observ_domicilio,
    candidate.observ_domicilio_2,
    candidate.municipio
  ]
    .map(toDisplayValue)
    .filter(Boolean)
    .join(" ")
}

const buildCandidateSearchText = (candidate: TransferAddressCandidate) =>
  [
    candidate.direccion,
    candidate.calle,
    candidate.numeropuerta,
    candidate.observ_domicilio,
    candidate.observ_domicilio_2,
    candidate.municipio,
    candidate.razon_social,
    candidate.domicilio_fiscal
  ]
    .map(toDisplayValue)
    .filter(Boolean)
    .join(" ")

type AssignmentModalProps = {
  transfer: UnidentifiedTransferenciaResult
  addresses: TransferAddressCandidate[]
  isAssigning: boolean
  onCancel: () => void
  onAssign: (candidate: TransferAddressCandidate) => void
}

function AssignmentModal({
  transfer,
  addresses,
  isAssigning,
  onCancel,
  onAssign
}: AssignmentModalProps) {
  const [query, setQuery] = useState("")
  const [selectedCandidate, setSelectedCandidate] = useState<TransferAddressCandidate | null>(null)

  const suggestions = useMemo(() => {
    const normalizedQuery = normalizeSearchText(query)
    if (!normalizedQuery) {
      return []
    }

    return addresses
      .map(candidate => {
        const searchText = normalizeSearchText(buildCandidateSearchText(candidate))
        const index = searchText.indexOf(normalizedQuery)
        return { candidate, index }
      })
      .filter(match => match.index >= 0)
      .sort((left, right) => left.index - right.index)
      .slice(0, MAX_SUGGESTIONS)
      .map(match => match.candidate)
  }, [addresses, query])

  const handleQueryChange = (value: string) => {
    setQuery(value)
    setSelectedCandidate(null)
  }

  return (
    <div className="image-modal" role="dialog" aria-modal="true">
      <div className="image-modal__panel transfer-assign-modal">
        <div className="image-modal__header">
          <div>
            <h3 className="image-modal__title">Identificar transferencia</h3>
            <p className="transfer-assign-modal__intro">
              {transfer.nombre_asociado || "Sin nombre"} - {formatAmount(transfer.monto)}
            </p>
          </div>
          <button
            className="image-modal__close action-button--neutral"
            type="button"
            onClick={onCancel}
            disabled={isAssigning}
          >
            Cerrar
          </button>
        </div>

        <div className="transfer-assign-modal__summary">
          <span>{transfer.cvu_cbu}</span>
          <span>{formatDate(transfer)}</span>
          {Number(transfer.transferencias_mismo_cvu ?? 0) > 1 ? (
            <span>{transfer.transferencias_mismo_cvu} transferencias con este CBU/CVU</span>
          ) : null}
        </div>

        <label className="transfer-assign-modal__search">
          <span>Buscar domicilio</span>
          <input
            value={query}
            onChange={event => handleQueryChange(event.target.value)}
            placeholder="Escriba calle, numero, barrio, observacion..."
            autoFocus
            disabled={isAssigning}
          />
        </label>

        <div className="transfer-assign-modal__suggestions">
          {suggestions.length > 0 ? (
            suggestions.map(candidate => {
              const isSelected =
                selectedCandidate?.cod_cliente === candidate.cod_cliente &&
                selectedCandidate?.nro_lugar_entrega === candidate.nro_lugar_entrega
              return (
                <button
                  key={`${candidate.cod_cliente}-${candidate.nro_lugar_entrega}`}
                  className={`transfer-address-suggestion${isSelected ? " selected" : ""}`}
                  type="button"
                  onClick={() => setSelectedCandidate(candidate)}
                  disabled={isAssigning}
                >
                  <span className="transfer-address-suggestion__address">
                    {buildAddressLabel(candidate) || "Sin domicilio"}
                  </span>
                  <span className="transfer-address-suggestion__meta">
                    {toDisplayValue(candidate.razon_social) || "Sin razon social"}
                  </span>
                </button>
              )
            })
          ) : (
            <div className="transfer-assign-modal__empty">
              {query.trim()
                ? "No se encontraron domicilios con esa busqueda."
                : "Escriba para buscar domicilios."}
            </div>
          )}
        </div>

        <div className="duplicate-transfer-modal__actions">
          <button
            className="image-modal__close"
            type="button"
            onClick={onCancel}
            disabled={isAssigning}
          >
            Cancelar
          </button>
          <button
            className="fetch-button action-button--confirm"
            type="button"
            onClick={() => selectedCandidate && onAssign(selectedCandidate)}
            disabled={!selectedCandidate || isAssigning}
          >
            {isAssigning ? "Asignando..." : "Asignar"}
          </button>
        </div>
      </div>
    </div>
  )
}

type CobroComprobanteModalProps = {
  originalLabel: string
  isChecking: boolean
  errorMessage: string | null
  onCancel: () => void
  onConfirm: (comprobante: SelectedComprobante) => void
}

function CobroComprobanteModal({
  originalLabel,
  isChecking,
  errorMessage,
  onCancel,
  onConfirm
}: CobroComprobanteModalProps) {
  const [tipoComprobante, setTipoComprobante] =
    useState<(typeof COMPROBANTE_TYPES)[number]>("FA")
  const [prefijo, setPrefijo] = useState("")
  const [numero, setNumero] = useState("")

  const handleIntegerChange = (
    value: string,
    setter: React.Dispatch<React.SetStateAction<string>>
  ) => {
    setter(value.replace(/\D/g, ""))
  }

  const canConfirm = prefijo.length > 0 && numero.length > 0 && !isChecking

  return (
    <div className="image-modal" role="dialog" aria-modal="true">
      <div className="image-modal__panel transfer-comprobante-modal">
        <div className="image-modal__header">
          <div>
            <h3 className="image-modal__title">Comprobante ya utilizado</h3>
            <p className="transfer-assign-modal__intro">
              {originalLabel} ya existe en Cobros. Ingrese el nuevo comprobante.
            </p>
          </div>
        </div>

        <div className="transfer-comprobante-modal__fields">
          <label className="transfer-comprobante-modal__field">
            <span>Tipo</span>
            <select
              value={tipoComprobante}
              onChange={event =>
                setTipoComprobante(event.target.value as (typeof COMPROBANTE_TYPES)[number])
              }
              disabled={isChecking}
            >
              {COMPROBANTE_TYPES.map(type => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>

          <label className="transfer-comprobante-modal__field">
            <span>Prefijo</span>
            <input
              value={prefijo}
              onChange={event => handleIntegerChange(event.target.value, setPrefijo)}
              inputMode="numeric"
              placeholder="0"
              disabled={isChecking}
            />
          </label>

          <label className="transfer-comprobante-modal__field">
            <span>Numero</span>
            <input
              value={numero}
              onChange={event => handleIntegerChange(event.target.value, setNumero)}
              inputMode="numeric"
              placeholder="1234"
              disabled={isChecking}
            />
          </label>
        </div>

        {errorMessage ? (
          <div className="transfer-comprobante-modal__error">{errorMessage}</div>
        ) : null}

        <div className="duplicate-transfer-modal__actions">
          <button
            className="image-modal__close action-button--neutral"
            type="button"
            onClick={onCancel}
            disabled={isChecking}
          >
            Cancelar
          </button>
          <button
            className="fetch-button action-button--confirm"
            type="button"
            onClick={() =>
              onConfirm({
                tipoComprobante,
                prefijo,
                numero
              })
            }
            disabled={!canConfirm}
          >
            {isChecking ? "Verificando..." : "Confirmar"}
          </button>
        </div>
      </div>
    </div>
  )
}

type RetentionCobroModalProps = {
  addresses: TransferAddressCandidate[]
  onCancel: () => void
  onSaved: (message: string) => void
}

function RetentionCobroModal({ addresses, onCancel, onSaved }: RetentionCobroModalProps) {
  const electronAPI = window.electronAPI
  const [searchMode, setSearchMode] = useState<"client" | "invoice">("client")
  const [query, setQuery] = useState("")
  const [invoiceSuggestions, setInvoiceSuggestions] = useState<CobroVentaSearchResult["rows"]>([])
  const [selectedCandidate, setSelectedCandidate] = useState<TransferAddressCandidate | null>(null)
  const [ventas, setVentas] = useState<TransferVentaResult[]>([])
  const [selectedVentas, setSelectedVentas] = useState<TransferVentaResult[]>([])
  const [areBillsConfirmed, setAreBillsConfirmed] = useState(false)
  const [receiptVenta, setReceiptVenta] = useState<TransferVentaResult | null>(null)
  const [amountInput, setAmountInput] = useState("")
  const [retencionesInputs, setRetencionesInputs] = useState<string[]>([])
  const [receiptDate, setReceiptDate] = useState(todayIso)
  const [isLoading, setIsLoading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const suggestions = useMemo(() => {
    const normalizedQuery = normalizeSearchText(query)
    if (!normalizedQuery) {
      return []
    }
    return addresses
      .map(candidate => {
        const text = normalizeSearchText(buildCandidateSearchText(candidate))
        return { candidate, index: text.indexOf(normalizedQuery) }
      })
      .filter(match => match.index >= 0)
      .sort((left, right) => left.index - right.index)
      .slice(0, MAX_SUGGESTIONS)
      .map(match => match.candidate)
  }, [addresses, query])

  const visibleVentas = useMemo(
    () =>
      selectedCandidate
        ? ventas.filter(
            venta =>
              Number(venta.cod_cliente) === Number(selectedCandidate.cod_cliente) &&
              Number(venta.nro_lugar_entrega) === Number(selectedCandidate.nro_lugar_entrega) &&
              !isCreditNote(venta)
          )
        : [],
    [selectedCandidate, ventas]
  )
  const selectedKeys = new Set(selectedVentas.map(getVentaKey))
  const amount = parseRetencionesInput(amountInput)
  const retenciones = retencionesInputs.reduce(
    (total, value) => total + parseRetencionesInput(value),
    0
  )
  const available = amount
  const receivedAmount = amount - retenciones
  const selectedTotal = selectedVentas.reduce((total, venta) => total + getVentaDebt(venta), 0)

  const loadCandidate = useCallback(
    async (candidate: TransferAddressCandidate) => {
      if (!electronAPI?.listTransferVentas) {
        setError("No se encuentra disponible la lista de ventas.")
        return
      }
      setSelectedCandidate(candidate)
      setSelectedVentas([])
      setAreBillsConfirmed(false)
      setReceiptVenta(null)
      setVentas([])
      setError(null)
      setIsLoading(true)
      try {
        const result = await electronAPI.listTransferVentas({
          codCliente: candidate.cod_cliente,
          nroLugarEntrega: candidate.nro_lugar_entrega,
          includeAll: true
        })
        if (result.error) {
          throw new Error(result.details || result.error)
        }
        setVentas(result.rows ?? [])
      } catch (loadError) {
        setError(loadError instanceof Error ? loadError.message : "No se pudieron cargar las facturas.")
      } finally {
        setIsLoading(false)
      }
    },
    [electronAPI]
  )

  useEffect(() => {
    if (searchMode !== "invoice" || query.trim().length < 2 || !electronAPI?.searchCobroVentas) {
      setInvoiceSuggestions([])
      return
    }

    const timeoutId = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await electronAPI.searchCobroVentas({ query })
          if (result.error) {
            throw new Error(result.details || result.error)
          }
          setInvoiceSuggestions(result.rows ?? [])
        } catch (searchError) {
          setInvoiceSuggestions([])
          setError(searchError instanceof Error ? searchError.message : "No se pudo buscar la factura.")
        }
      })()
    }, 180)

    return () => window.clearTimeout(timeoutId)
  }, [electronAPI, query, searchMode])

  const handleInvoiceSelect = async (invoice: NonNullable<CobroVentaSearchResult["rows"]>[number]) => {
    const candidate: TransferAddressCandidate = {
      cod_cliente: Number(invoice.cod_cliente),
      nro_lugar_entrega: Number(invoice.nro_lugar_entrega),
      razon_social: invoice.razon_social,
      direccion: invoice.direccion
    }
    await loadCandidate(candidate)
    setSelectedVentas([
      {
        tipo_comprobante: invoice.tipo_comprobante,
        prefijo: invoice.prefijo,
        numero: invoice.numero,
        fecha_vencimiento: "",
        cod_cliente: invoice.cod_cliente,
        nro_lugar_entrega: invoice.nro_lugar_entrega,
        cliente: `${invoice.cod_cliente}-${invoice.nro_lugar_entrega}`,
        monto: invoice.deuda,
        deuda: invoice.deuda
      }
    ])
    setQuery("")
    setInvoiceSuggestions([])
  }

  const toggleVenta = (venta: TransferVentaResult) => {
    if (isVentaBlocked(venta) || isLoading || isSaving) {
      return
    }
    const key = getVentaKey(venta)
    if (selectedKeys.has(key)) {
      setReceiptVenta(receipt => getVentaKey(receipt ?? venta) === key ? null : receipt)
    }
    setSelectedVentas(current => {
      if (current.some(candidate => getVentaKey(candidate) === key)) {
        return current.filter(candidate => getVentaKey(candidate) !== key)
      }
      if (selectedTotal + getVentaDebt(venta) > amount) {
        setError("El total seleccionado supera el total del cobro.")
        return current
      }
      setError(null)
      setAreBillsConfirmed(false)
      setReceiptVenta(null)
      return [...current, venta]
    })
  }

  const handleSave = async () => {
    if (!electronAPI?.createRetentionCobro || !electronAPI?.checkCobroComprobante || !selectedCandidate) {
      return
    }
    if (selectedVentas.length === 0) {
      setError("Seleccione al menos una factura para imputar.")
      return
    }
    if (!receiptVenta) {
      setError("Seleccione el comprobante de cobro.")
      return
    }
    if (amount <= 0) {
      setError("Ingrese el total del cobro.")
      return
    }
    if (retenciones > amount) {
      setError("Las retenciones no pueden superar el total del cobro.")
      return
    }
    if (selectedTotal > amount) {
      setError("El total seleccionado supera el total del cobro.")
      return
    }

    setIsSaving(true)
    setError(null)
    try {
      const comprobante = {
        tipoComprobante: receiptVenta.tipo_comprobante,
        prefijo: receiptVenta.prefijo,
        numero: receiptVenta.numero
      }
      const existing = await electronAPI.checkCobroComprobante(comprobante)
      if (existing.error) {
        throw new Error(existing.details || existing.error)
      }
      if (existing.exists) {
        throw new Error("Ese comprobante de cobro ya existe.")
      }
      const result = await electronAPI.createRetentionCobro({
        receiptComprobante: comprobante,
        receiptClient: {
          codCliente: selectedCandidate.cod_cliente,
          nroLugarEntrega: selectedCandidate.nro_lugar_entrega
        },
        amount,
        retenciones: retencionesInputs,
        selectedVentas: selectedVentas.map(venta => ({
          tipoComprobante: venta.tipo_comprobante,
          prefijo: venta.prefijo,
          numero: venta.numero
        })),
        receiptDate
      })
      if (result.error) {
        throw new Error(result.details || result.error)
      }
      const applied = result.inserted_cobros_aplicados ?? 0
      onSaved(
        `Cobro guardado con ${applied} aplicacion${applied === 1 ? "" : "es"}${retenciones > 0 ? ` y ${retencionesInputs.filter(value => parseRetencionesInput(value) > 0).length} retencion${retencionesInputs.filter(value => parseRetencionesInput(value) > 0).length === 1 ? "" : "es"}` : ""}.`
      )
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "No se pudo guardar el cobro.")
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="image-modal" role="dialog" aria-modal="true">
      <div className="image-modal__panel retention-cobro-modal">
        <div className="image-modal__header">
          <div>
            <h3 className="image-modal__title">Cobro con retencion</h3>
            <p className="transfer-assign-modal__intro">
              Registra un recibo, su retencion y la imputacion a facturas pendientes.
            </p>
          </div>
          <button className="image-modal__close action-button--neutral" type="button" onClick={onCancel} disabled={isSaving}>
            Cerrar
          </button>
        </div>

        <div className="retention-cobro-modal__lookup">
          <label className="retention-cobro-modal__mode">
            <span>Buscar por</span>
            <select
              value={searchMode}
              onChange={event => {
                setSearchMode(event.target.value as "client" | "invoice")
                setQuery("")
                setInvoiceSuggestions([])
                setSelectedCandidate(null)
                setSelectedVentas([])
                setAreBillsConfirmed(false)
                setReceiptVenta(null)
              }}
              disabled={isSaving}
            >
              <option value="client">Cliente / punto</option>
              <option value="invoice">Factura</option>
            </select>
          </label>
          <label className="transfer-assign-modal__search">
            <span>{searchMode === "client" ? "Buscar cliente / punto" : "Buscar factura"}</span>
            <input
              value={query}
              onChange={event => {
                setQuery(event.target.value)
                setSelectedCandidate(null)
                setSelectedVentas([])
                setAreBillsConfirmed(false)
                setReceiptVenta(null)
              }}
              placeholder={searchMode === "client" ? "Domicilio, cliente o localidad" : "Ej. FB 7 48898 o 48898"}
              autoFocus
              disabled={isSaving}
            />
          </label>
        </div>

        {query.trim() && !selectedCandidate && searchMode === "client" ? (
          <div className="retention-cobro-modal__suggestions">
            {suggestions.map(candidate => (
              <button key={`${candidate.cod_cliente}-${candidate.nro_lugar_entrega}`} type="button" className="transfer-address-suggestion" onClick={() => void loadCandidate(candidate)} disabled={isLoading || isSaving}>
                <span className="transfer-address-suggestion__address">{buildAddressLabel(candidate) || "Sin domicilio"}</span>
                <span className="transfer-address-suggestion__meta">{toDisplayValue(candidate.razon_social)} · {candidate.cod_cliente}/{candidate.nro_lugar_entrega}</span>
              </button>
            ))}
            {suggestions.length === 0 ? <div className="transfer-assign-modal__empty">Sin coincidencias.</div> : null}
          </div>
        ) : null}

        {query.trim() && !selectedCandidate && searchMode === "invoice" ? (
          <div className="retention-cobro-modal__suggestions">
            {invoiceSuggestions.map(invoice => (
              <button
                key={`${invoice.tipo_comprobante}-${invoice.prefijo}-${invoice.numero}`}
                type="button"
                className="transfer-address-suggestion"
                onClick={() => void handleInvoiceSelect(invoice)}
                disabled={isLoading || isSaving}
              >
                <span className="transfer-address-suggestion__address">
                  {invoice.tipo_comprobante}/{invoice.prefijo}-{invoice.numero} · {formatAmount(invoice.deuda)}
                </span>
                <span className="transfer-address-suggestion__meta">
                  {toDisplayValue(invoice.razon_social)} · {toDisplayValue(invoice.direccion)} · {invoice.cod_cliente}/{invoice.nro_lugar_entrega}
                </span>
              </button>
            ))}
            {invoiceSuggestions.length === 0 ? <div className="transfer-assign-modal__empty">Escriba al menos dos caracteres del comprobante.</div> : null}
          </div>
        ) : null}

        {selectedCandidate ? (
          <>
            <div className="retention-cobro-modal__selected-client">
              <strong>{toDisplayValue(selectedCandidate.razon_social) || "Cliente"}</strong>
              <span>{buildAddressLabel(selectedCandidate) || "Sin domicilio"}</span>
              <small>Cliente {selectedCandidate.cod_cliente} / Punto {selectedCandidate.nro_lugar_entrega}</small>
            </div>
            <div className="retention-cobro-modal__payment-fields">
              <label><span>Fecha cobro</span><input type="date" value={receiptDate} onChange={event => setReceiptDate(event.target.value)} disabled={isSaving} /></label>
              <label><span>Total cobro</span><input value={amountInput} onChange={event => setAmountInput(sanitizeDecimalInput(event.target.value))} inputMode="decimal" placeholder="0" disabled={isSaving} /></label>
              <strong>Retenido: {formatAmount(String(retenciones))}</strong>
              <strong>Recibido: {formatAmount(String(receivedAmount))}</strong>
            </div>
            <div className="retention-cobro-modal__retentions">
              <div><strong>Retenciones</strong><span>Se guardan como registros separados del mismo cobro.</span></div>
              {retencionesInputs.map((value, index) => (
                <label key={index}>
                  <span>Retencion {index + 1}</span>
                  <input value={value} onChange={event => setRetencionesInputs(current => current.map((item, itemIndex) => itemIndex === index ? sanitizeDecimalInput(event.target.value) : item))} inputMode="decimal" placeholder="0" disabled={isSaving} />
                  <button type="button" className="image-modal__close" onClick={() => setRetencionesInputs(current => current.filter((_item, itemIndex) => itemIndex !== index))} disabled={isSaving}>Quitar</button>
                </label>
              ))}
              <button type="button" className="image-modal__close" onClick={() => setRetencionesInputs(current => [...current, ""])} disabled={isSaving}>Agregar retencion</button>
            </div>
            <div className="retention-cobro-modal__ventas">
              <div className="retention-cobro-modal__ventas-header">
                <strong>{areBillsConfirmed ? "Seleccione comprobante de cobro" : "Facturas pendientes"}</strong>
                <span>Seleccionado: {formatAmount(String(selectedTotal))}</span>
                {!areBillsConfirmed ? (
                  <button type="button" className="image-modal__close" onClick={() => setAreBillsConfirmed(true)} disabled={selectedVentas.length === 0 || isSaving}>Confirmar facturas</button>
                ) : (
                  <button type="button" className="image-modal__close" onClick={() => { setAreBillsConfirmed(false); setReceiptVenta(null) }} disabled={isSaving}>Editar facturas</button>
                )}
              </div>
              {isLoading ? <div className="transfer-identified-modal__blank">Cargando facturas...</div> : null}
              {!isLoading && (!areBillsConfirmed ? visibleVentas.length === 0 : selectedVentas.length === 0) ? <div className="transfer-identified-modal__blank">No hay facturas pendientes para este punto.</div> : null}
              {!isLoading ? (areBillsConfirmed ? selectedVentas : visibleVentas).map(venta => {
                const selected = selectedKeys.has(getVentaKey(venta))
                const blocked = isVentaBlocked(venta)
                const receiptSelected = getVentaKey(receiptVenta ?? venta) === getVentaKey(venta) && receiptVenta !== null
                return <button key={getVentaKey(venta)} type="button" className={`transfer-venta-card${selected ? " selected" : ""}${areBillsConfirmed ? " receipt-mode" : ""}${receiptSelected ? " receipt-selected" : ""}${blocked ? " transfer-venta-card--blocked" : ""}`} onClick={() => areBillsConfirmed ? setReceiptVenta(venta) : toggleVenta(venta)} disabled={blocked || isSaving}>
                  <span className="transfer-venta-card__bill">{buildVentaLabel(venta)}</span>
                  <span className="transfer-venta-card__date">{formatOperationDate(venta.fecha_vencimiento)}</span>
                  <span className="transfer-venta-card__amount">{formatAmount(venta.monto)}</span>
                  <span className="transfer-venta-card__debt">{areBillsConfirmed ? (receiptSelected ? "Comprobante" : "Usar comprobante") : (blocked ? "No disponible" : formatAmount(String(getVentaDebt(venta))))}</span>
                </button>
              }) : null}
            </div>
          </>
        ) : null}

        {error ? <div className="transfer-comprobante-modal__error">{error}</div> : null}
        <div className="duplicate-transfer-modal__actions">
          <button className="image-modal__close action-button--neutral" type="button" onClick={onCancel} disabled={isSaving}>Cancelar</button>
          <button className="fetch-button action-button--confirm" type="button" onClick={() => void handleSave()} disabled={!selectedCandidate || !receiptVenta || selectedVentas.length === 0 || isSaving}>
            {isSaving ? "Guardando..." : "Guardar cobro"}
          </button>
        </div>
      </div>
    </div>
  )
}

type IdentifiedDetailsModalProps = {
  transfer: UnidentifiedTransferenciaResult
  ventas: TransferVentaResult[]
  ventaAddresses: TransferVentaAddressResult[]
  selectedPaymentVentas: TransferVentaResult[]
  selectedReceiptsByClient: Record<string, SelectedReceipt>
  areBillsConfirmed: boolean
  activeReceiptClientKey: string | null
  isCheckingCobro: boolean
  isSavingPayment: boolean
  isLoadingVentas: boolean
  ventasError: string | null
  retencionesInput: string
  onCancel: () => void
  onTogglePaymentVenta: (venta: TransferVentaResult) => void
  onConfirmBillSelection: () => void
  onEditBillSelection: () => void
  onSelectReceiptClient: (clientKey: string) => void
  onSelectReceiptVenta: (venta: TransferVentaResult) => void
  onRetencionesChange: (value: string) => void
  onSavePayment: () => void
}

function IdentifiedDetailsModal({
  transfer,
  ventas,
  ventaAddresses,
  selectedPaymentVentas,
  selectedReceiptsByClient,
  areBillsConfirmed,
  activeReceiptClientKey,
  isCheckingCobro,
  isSavingPayment,
  isLoadingVentas,
  ventasError,
  retencionesInput,
  onCancel,
  onTogglePaymentVenta,
  onConfirmBillSelection,
  onEditBillSelection,
  onSelectReceiptClient,
  onSelectReceiptVenta,
  onRetencionesChange,
  onSavePayment
}: IdentifiedDetailsModalProps) {
  const [hoveredClientKey, setHoveredClientKey] = useState<string | null>(null)
  const transferAmount = Number(transfer.monto)
  const retencionesAmount = parseRetencionesInput(retencionesInput)
  const availableAmount = (Number.isFinite(transferAmount) ? transferAmount : 0) + retencionesAmount
  const accumulated = selectedPaymentVentas.reduce((total, venta) => total + getVentaDebt(venta), 0)
  const canSelectMore = accumulated < availableAmount
  const selectedVentaKeys = new Set(selectedPaymentVentas.map(getVentaKey))
  const selectedReceiptClients = useMemo(() => {
    const entries: Array<{
      key: string
      codCliente: string | number
      nroLugarEntrega: string | number
    }> = []
    const seen = new Set<string>()
    selectedPaymentVentas.forEach(venta => {
      const key = getVentaClientKey(venta)
      if (seen.has(key)) {
        return
      }
      seen.add(key)
      entries.push({
        key,
        codCliente: venta.cod_cliente,
        nroLugarEntrega: venta.nro_lugar_entrega
      })
    })
    return entries
  }, [selectedPaymentVentas])
  const selectedReceiptClientKeys = new Set(selectedReceiptClients.map(client => client.key))
  const firstMissingReceiptClientKey =
    selectedReceiptClients.find(client => !selectedReceiptsByClient[client.key])?.key ?? null
  const effectiveActiveReceiptClientKey =
    activeReceiptClientKey &&
    selectedReceiptClientKeys.has(activeReceiptClientKey) &&
    (
      Boolean(selectedReceiptsByClient[activeReceiptClientKey]) ||
      activeReceiptClientKey === firstMissingReceiptClientKey ||
      firstMissingReceiptClientKey === null
    )
      ? activeReceiptClientKey
      : firstMissingReceiptClientKey ?? selectedReceiptClients[0]?.key ?? null
  const allReceiptsSelected =
    selectedReceiptClients.length > 0 &&
    selectedReceiptClients.every(client => Boolean(selectedReceiptsByClient[client.key]))
  const addressByClient = useMemo(() => {
    const entries = new Map<string, TransferVentaAddressResult>()
    ventaAddresses.forEach(address => {
      entries.set(getClientKey(address.cod_cliente, address.nro_lugar_entrega), address)
    })
    return entries
  }, [ventaAddresses])
  const hoveredAddress = hoveredClientKey ? addressByClient.get(hoveredClientKey) ?? null : null
  const summaryText = hoveredAddress
    ? `${toDisplayValue(hoveredAddress.cliente) || hoveredClientKey} - ${
        toDisplayValue(hoveredAddress.direccion) || "Sin domicilio cargado"
      }`
    : ""

  const handleVentaClick = (venta: TransferVentaResult) => {
    if (isVentaBlocked(venta)) {
      return
    }

    if (!areBillsConfirmed) {
      onTogglePaymentVenta(venta)
      return
    }

    onSelectReceiptVenta(venta)
  }

  return (
    <div className="image-modal" role="dialog" aria-modal="true">
      <div className="image-modal__panel transfer-identified-modal">
        <div className="image-modal__header transfer-identified-modal__header">
          <div>
            <h3 className="image-modal__title">Transferencia identificada</h3>
            <p className="transfer-assign-modal__intro">
              {transfer.nombre_asociado || "Sin nombre"} - {formatAmount(transfer.monto)}
            </p>
            <p className="transfer-assign-modal__intro transfer-identified-modal__receipt-date">
              Fecha comprobante: {formatDate(transfer)}
            </p>
          </div>
        </div>

        <div className="transfer-identified-modal__top-row">
          <div
            className={`transfer-identified-modal__summary${
              hoveredAddress ? " transfer-identified-modal__summary--hovered" : ""
            }`}
          >
            <span>{summaryText}</span>
          </div>
          <div className="transfer-identified-modal__retenciones">
            <label>
              <span>Retenciones</span>
              <input
                value={retencionesInput}
                onChange={event => onRetencionesChange(sanitizeDecimalInput(event.target.value))}
                inputMode="decimal"
                placeholder="0"
                disabled={isCheckingCobro || isSavingPayment}
              />
            </label>
            <strong>Disponible: {formatAmount(String(availableAmount))}</strong>
          </div>
        </div>

        <div
          className={`transfer-identified-modal__body${
            areBillsConfirmed ? " transfer-identified-modal__body--receipt-mode" : ""
          }`}
        >
          <div className="transfer-identified-modal__main">
            <div className="transfer-ventas-list">
              {isLoadingVentas ? (
                <div className="transfer-identified-modal__blank">Cargando ventas...</div>
              ) : ventasError ? (
                <div className="transfer-identified-modal__blank transfer-identified-modal__blank--error">
                  {ventasError}
                </div>
              ) : ventas.length > 0 ? (
                ventas.map(venta => {
                  const key = getVentaKey(venta)
                  const blocked = isVentaBlocked(venta)
                  const selected = selectedVentaKeys.has(key)
                  const ventaClientKey = getVentaClientKey(venta)
                  const receipt = selectedReceiptsByClient[ventaClientKey] ?? null
                  const receiptSelected = receipt?.sourceVentaKey === key
                  const cannotAdd = !areBillsConfirmed && !selected && !canSelectMore
                  const notASelectedClient =
                    areBillsConfirmed && !selectedReceiptClientKeys.has(ventaClientKey)
                  const inactiveReceiptClient =
                    areBillsConfirmed && ventaClientKey !== effectiveActiveReceiptClientKey
                  const disabled =
                    blocked ||
                    cannotAdd ||
                    notASelectedClient ||
                    inactiveReceiptClient ||
                    isCheckingCobro ||
                    isSavingPayment
                  const totalAmount = formatAmount(venta.monto)
                  const debtAmount = formatAmount(String(getVentaDebt(venta)))

                  return (
                    <button
                      key={key}
                      type="button"
                      className={`transfer-venta-card${areBillsConfirmed ? " receipt-mode" : ""}${blocked ? " transfer-venta-card--blocked" : ""}${selected ? " selected" : ""}${receiptSelected ? " receipt-selected" : ""}`}
                      onClick={() => {
                        if (!disabled) {
                          handleVentaClick(venta)
                        }
                      }}
                      onMouseEnter={() => setHoveredClientKey(ventaClientKey)}
                      onFocus={() => setHoveredClientKey(ventaClientKey)}
                      onMouseLeave={() => setHoveredClientKey(null)}
                      onBlur={() => setHoveredClientKey(null)}
                      aria-disabled={disabled}
                    >
                      <span className="transfer-venta-card__bill">
                        {buildVentaLabel(venta) || "Comprobante sin numero"}
                      </span>
                      <span className="transfer-venta-card__client">
                        {toDisplayValue(venta.cliente) ||
                          `${toDisplayValue(venta.cod_cliente)}-${toDisplayValue(venta.nro_lugar_entrega)}`}
                      </span>
                      <span className="transfer-venta-card__date">
                        {formatOperationDate(venta.fecha_vencimiento)}
                      </span>
                      <span className="transfer-venta-card__amount">
                        {totalAmount}
                      </span>
                      <span className="transfer-venta-card__debt">
                        {!blocked ? debtAmount : "-"}
                      </span>
                    </button>
                  )
                })
              ) : (
                <div className="transfer-identified-modal__blank">
                  No hay ventas en los ultimos 12 meses.
                </div>
              )}
            </div>

            <div className="transfer-identified-modal__accumulated">
              <span>Transferencia: {formatAmount(transfer.monto)}</span>
              <span>Retenciones: {formatAmount(String(retencionesAmount))}</span>
              <strong>DISPONIBLE: {formatAmount(String(availableAmount))}</strong>
              <strong>ACUMULADO: {formatAmount(String(accumulated))}</strong>
            </div>
          </div>

          <div
            className={`transfer-identified-modal__check-panel${
              areBillsConfirmed ? " transfer-identified-modal__check-panel--receipts" : ""
            }`}
          >
            <span className="transfer-identified-modal__check-title">Comprobantes</span>
            {areBillsConfirmed && selectedReceiptClients.length > 0 ? (
              <div className="transfer-identified-modal__receipt-boxes">
                {selectedReceiptClients.map(client => {
                  const receipt = selectedReceiptsByClient[client.key] ?? null
                  const isActive = effectiveActiveReceiptClientKey === client.key
                  return (
                    <button
                      key={client.key}
                      type="button"
                      className={`transfer-receipt-box${receipt ? " selected" : ""}${isActive ? " active" : ""}`}
                      onClick={() => onSelectReceiptClient(client.key)}
                      disabled={isCheckingCobro || isSavingPayment}
                      title={receipt ? "Cambiar comprobante" : "Seleccionar comprobante"}
                    >
                      <span className="transfer-receipt-box__client">{client.key}</span>
                      <strong>
                        {receipt
                          ? buildComprobanteLabel(receipt.comprobante)
                          : isCheckingCobro && isActive
                            ? "Verificando..."
                            : "ELEGIR"}
                      </strong>
                    </button>
                  )
                })}
              </div>
            ) : null}
            {areBillsConfirmed ? (
              <button
                type="button"
                className="image-modal__close action-button--neutral"
                onClick={onEditBillSelection}
                disabled={isCheckingCobro || isSavingPayment}
              >
                Editar facturas
              </button>
            ) : (
              <button
                type="button"
                className="fetch-button action-button--confirm"
                onClick={onConfirmBillSelection}
                disabled={
                  selectedPaymentVentas.length === 0 ||
                  isCheckingCobro ||
                  isSavingPayment ||
                  isLoadingVentas
                }
              >
                Confirmar facturas
              </button>
            )}
          </div>
        </div>

        <div className="duplicate-transfer-modal__actions">
          <button
            className="image-modal__close action-button--neutral"
            type="button"
            onClick={onCancel}
            disabled={isSavingPayment}
          >
            Cancelar
          </button>
          <button
            className="fetch-button action-button--confirm"
            type="button"
            onClick={onSavePayment}
            disabled={
              !areBillsConfirmed ||
              !allReceiptsSelected ||
              selectedPaymentVentas.length === 0 ||
              isCheckingCobro ||
              isSavingPayment
            }
          >
            {isSavingPayment ? "Guardando..." : "Guardar"}
          </button>
        </div>
      </div>
    </div>
  )
}

type TransferenciasViewProps = {
  isAdmin?: boolean
}

type TransferenciasMode = "unidentified" | "identified"

export default function TransferenciasView({
  isAdmin = false
}: TransferenciasViewProps) {
  const electronAPI = window.electronAPI
  const [activeMode, setActiveMode] = useState<TransferenciasMode>("unidentified")
  const [transfers, setTransfers] = useState<UnidentifiedTransferenciaResult[]>([])
  const [identifiedTransfers, setIdentifiedTransfers] = useState<UnidentifiedTransferenciaResult[]>([])
  const [addresses, setAddresses] = useState<TransferAddressCandidate[]>([])
  const [selectedTransfer, setSelectedTransfer] = useState<UnidentifiedTransferenciaResult | null>(null)
  const [selectedIdentifiedTransfer, setSelectedIdentifiedTransfer] =
    useState<UnidentifiedTransferenciaResult | null>(null)
  const [assignmentTransfer, setAssignmentTransfer] = useState<UnidentifiedTransferenciaResult | null>(null)
  const [isRetentionCobroOpen, setIsRetentionCobroOpen] = useState(false)
  const [identifiedDetailsTransfer, setIdentifiedDetailsTransfer] =
    useState<UnidentifiedTransferenciaResult | null>(null)
  const [transferVentas, setTransferVentas] = useState<TransferVentaResult[]>([])
  const [transferVentaAddresses, setTransferVentaAddresses] = useState<TransferVentaAddressResult[]>([])
  const [selectedPaymentVentas, setSelectedPaymentVentas] = useState<TransferVentaResult[]>([])
  const [selectedReceiptsByClient, setSelectedReceiptsByClient] =
    useState<Record<string, SelectedReceipt>>({})
  const [retencionesInput, setRetencionesInput] = useState("0")
  const [areBillsConfirmed, setAreBillsConfirmed] = useState(false)
  const [activeReceiptClientKey, setActiveReceiptClientKey] = useState<string | null>(null)
  const [pendingReplacementReceipt, setPendingReplacementReceipt] =
    useState<PendingReceiptReplacement | null>(null)
  const [isLoadingTransfers, setIsLoadingTransfers] = useState(false)
  const [isLoadingIdentifiedTransfers, setIsLoadingIdentifiedTransfers] = useState(false)
  const [isLoadingAddresses, setIsLoadingAddresses] = useState(false)
  const [isLoadingVentas, setIsLoadingVentas] = useState(false)
  const [isCheckingCobro, setIsCheckingCobro] = useState(false)
  const [isSavingPayment, setIsSavingPayment] = useState(false)
  const [isAssigning, setIsAssigning] = useState(false)
  const [ventasError, setVentasError] = useState<string | null>(null)
  const [replacementError, setReplacementError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useAutoDismissMessage(statusMessage, setStatusMessage, STATUS_DURATION_MS)
  useAutoDismissMessage(errorMessage, setErrorMessage, STATUS_DURATION_MS)

  const loadTransfers = useCallback(async () => {
    if (!electronAPI?.listUnidentifiedTransferencias) {
      setErrorMessage("No se encuentra disponible la lista de transferencias.")
      return
    }

    setIsLoadingTransfers(true)
    try {
      const result: UnidentifiedTransferenciasResult =
        await electronAPI.listUnidentifiedTransferencias()
      if (result.error) {
        throw new Error(result.details || result.error)
      }
      setTransfers(result.rows ?? [])
    } catch (error) {
      console.error("No se pudieron cargar las transferencias sin identificar:", error)
      setTransfers([])
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Error desconocido al cargar transferencias."
      )
    } finally {
      setIsLoadingTransfers(false)
    }
  }, [electronAPI])

  const loadIdentifiedTransfers = useCallback(async () => {
    if (!electronAPI?.listIdentifiedTransferencias) {
      setErrorMessage("No se encuentra disponible la lista de transferencias identificadas.")
      return
    }

    setIsLoadingIdentifiedTransfers(true)
    try {
      const result: UnidentifiedTransferenciasResult =
        await electronAPI.listIdentifiedTransferencias()
      if (result.error) {
        throw new Error(result.details || result.error)
      }
      setIdentifiedTransfers(result.rows ?? [])
    } catch (error) {
      console.error("No se pudieron cargar las transferencias identificadas:", error)
      setIdentifiedTransfers([])
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Error desconocido al cargar transferencias identificadas."
      )
    } finally {
      setIsLoadingIdentifiedTransfers(false)
    }
  }, [electronAPI])

  const loadAddresses = useCallback(async () => {
    if (!electronAPI?.listTransferAddressCandidates) {
      setErrorMessage("No se encuentra disponible la lista de domicilios.")
      return
    }

    setIsLoadingAddresses(true)
    try {
      const result: TransferAddressCandidatesResult =
        await electronAPI.listTransferAddressCandidates()
      if (result.error) {
        throw new Error(result.details || result.error)
      }
      setAddresses(result.rows ?? [])
    } catch (error) {
      console.error("No se pudieron cargar los domicilios:", error)
      setAddresses([])
      setErrorMessage(
        error instanceof Error ? error.message : "Error desconocido al cargar domicilios."
      )
    } finally {
      setIsLoadingAddresses(false)
    }
  }, [electronAPI])

  const loadTransferVentas = useCallback(
    async (transfer: UnidentifiedTransferenciaResult) => {
      if (!electronAPI?.listTransferVentas) {
        setVentasError("No se encuentra disponible la lista de ventas.")
        return
      }

      if (transfer.cod_cliente === null || transfer.cod_cliente === undefined ||
          transfer.nro_lugar_entrega === null || transfer.nro_lugar_entrega === undefined) {
        setVentasError("La transferencia no tiene cliente/lugar asociado.")
        return
      }

      setIsLoadingVentas(true)
      setVentasError(null)
      setTransferVentas([])
      setTransferVentaAddresses([])
      setSelectedPaymentVentas([])
      setSelectedReceiptsByClient({})
      setRetencionesInput(initialRetencionesInput(transfer.retenciones))
      setAreBillsConfirmed(false)
      setActiveReceiptClientKey(null)
      setPendingReplacementReceipt(null)
      setReplacementError(null)

      try {
        const result: TransferVentasResult = await electronAPI.listTransferVentas({
          codCliente: transfer.cod_cliente,
          nroLugarEntrega: transfer.nro_lugar_entrega,
          cvuCbu: transfer.cvu_cbu
        })
        if (result.error) {
          throw new Error(result.details || result.error)
        }
        setTransferVentas(result.rows ?? [])
        setTransferVentaAddresses(result.addresses ?? [])
      } catch (error) {
        console.error("No se pudieron cargar las ventas de la transferencia:", error)
        setTransferVentas([])
        setTransferVentaAddresses([])
        setVentasError(
          error instanceof Error ? error.message : "Error desconocido al cargar ventas."
        )
      } finally {
        setIsLoadingVentas(false)
      }
    },
    [electronAPI]
  )

  useEffect(() => {
    void loadTransfers()
    void loadAddresses()
  }, [loadAddresses, loadTransfers])

  useEffect(() => {
    if (!isAdmin && activeMode !== "unidentified") {
      setActiveMode("unidentified")
    }
  }, [activeMode, isAdmin])

  const handleAssign = useCallback(
    async (candidate: TransferAddressCandidate) => {
      if (!assignmentTransfer || !electronAPI?.assignTransferenciaAccount) {
        return
      }

      setIsAssigning(true)
      setErrorMessage(null)

      try {
        const result: AssignTransferenciaAccountResult =
          await electronAPI.assignTransferenciaAccount({
            cvuCbu: assignmentTransfer.cvu_cbu,
            codCliente: candidate.cod_cliente,
            nroLugarEntrega: candidate.nro_lugar_entrega
          })
        if (result.error) {
          throw new Error(result.details || result.error)
        }

        const updatedCount = result.updated_transferencias ?? 0
        setTransfers(prev =>
          prev.filter(transfer => transfer.cvu_cbu !== assignmentTransfer.cvu_cbu)
        )
        setIdentifiedTransfers([])
        setSelectedTransfer(null)
        setAssignmentTransfer(null)
        setStatusMessage(
          `${updatedCount} transferencia${updatedCount === 1 ? "" : "s"} asignada${updatedCount === 1 ? "" : "s"}.`
        )
        void loadTransfers()
      } catch (error) {
        console.error("No se pudo asignar la transferencia:", error)
        setErrorMessage(
          error instanceof Error ? error.message : "Error desconocido al asignar transferencia."
        )
      } finally {
        setIsAssigning(false)
      }
    },
    [assignmentTransfer, electronAPI, loadTransfers]
  )

  const openAssignmentModal = useCallback((transfer: UnidentifiedTransferenciaResult | null) => {
    if (!transfer) {
      setErrorMessage("Seleccione una transferencia.")
      return
    }
    setSelectedTransfer(transfer)
    setAssignmentTransfer(transfer)
  }, [])

  const handleModeChange = useCallback(
    (mode: TransferenciasMode) => {
      setActiveMode(mode)
      setSelectedTransfer(null)
      setSelectedIdentifiedTransfer(null)
      setAssignmentTransfer(null)
      setIdentifiedDetailsTransfer(null)
      setTransferVentas([])
      setTransferVentaAddresses([])
      setSelectedPaymentVentas([])
      setSelectedReceiptsByClient({})
      setRetencionesInput("0")
      setAreBillsConfirmed(false)
      setActiveReceiptClientKey(null)
      setPendingReplacementReceipt(null)
      setReplacementError(null)
      setVentasError(null)

      if (mode === "unidentified") {
        void loadTransfers()
      } else {
        void loadIdentifiedTransfers()
      }
    },
    [loadIdentifiedTransfers, loadTransfers]
  )

  const handleRefresh = useCallback(() => {
    if (activeMode === "identified") {
      void loadIdentifiedTransfers()
      return
    }
    void loadTransfers()
  }, [activeMode, loadIdentifiedTransfers, loadTransfers])

  const openIdentifiedDetailsModal = useCallback(
    (transfer: UnidentifiedTransferenciaResult) => {
      setSelectedIdentifiedTransfer(transfer)
      setIdentifiedDetailsTransfer(transfer)
      void loadTransferVentas(transfer)
    },
    [loadTransferVentas]
  )

  const checkCobroComprobante = useCallback(
    async (comprobante: SelectedComprobante) => {
      if (!electronAPI?.checkCobroComprobante) {
        throw new Error("No se encuentra disponible la validacion de comprobantes.")
      }

      const result: CobroComprobanteCheckResult = await electronAPI.checkCobroComprobante({
        tipoComprobante: comprobante.tipoComprobante,
        prefijo: comprobante.prefijo,
        numero: comprobante.numero
      })
      if (result.error) {
        throw new Error(result.details || result.error)
      }

      return result.exists === true
    },
    [electronAPI]
  )

  const selectedReceiptClients = useMemo(() => {
    const entries: Array<{
      key: string
      codCliente: string | number
      nroLugarEntrega: string | number
    }> = []
    const seen = new Set<string>()
    selectedPaymentVentas.forEach(venta => {
      const key = getVentaClientKey(venta)
      if (seen.has(key)) {
        return
      }
      seen.add(key)
      entries.push({
        key,
        codCliente: venta.cod_cliente,
        nroLugarEntrega: venta.nro_lugar_entrega
      })
    })
    return entries
  }, [selectedPaymentVentas])

  const getFirstMissingReceiptClientKey = useCallback(
    (receipts: Record<string, SelectedReceipt> = selectedReceiptsByClient) =>
      selectedReceiptClients.find(client => !receipts[client.key])?.key ?? null,
    [selectedReceiptClients, selectedReceiptsByClient]
  )

  const handleConfirmBillSelection = useCallback(() => {
    if (selectedPaymentVentas.length === 0 || isCheckingCobro || isSavingPayment) {
      return
    }

    const allowedClientKeys = new Set(selectedReceiptClients.map(client => client.key))
    setSelectedReceiptsByClient(prev => {
      const next: Record<string, SelectedReceipt> = {}
      Object.entries(prev).forEach(([key, receipt]) => {
        if (allowedClientKeys.has(key)) {
          next[key] = receipt
        }
      })
      return next
    })
    setActiveReceiptClientKey(selectedReceiptClients[0]?.key ?? null)
    setAreBillsConfirmed(true)
    setPendingReplacementReceipt(null)
    setReplacementError(null)
  }, [isCheckingCobro, isSavingPayment, selectedPaymentVentas.length, selectedReceiptClients])

  const handleEditBillSelection = useCallback(() => {
    if (isCheckingCobro || isSavingPayment) {
      return
    }

    setAreBillsConfirmed(false)
    setSelectedReceiptsByClient({})
    setActiveReceiptClientKey(null)
    setPendingReplacementReceipt(null)
    setReplacementError(null)
  }, [isCheckingCobro, isSavingPayment])

  const handleSelectReceiptClient = useCallback(
    (clientKey: string) => {
      if (isCheckingCobro || isSavingPayment) {
        return
      }
      const firstMissingClientKey = getFirstMissingReceiptClientKey()
      if (!selectedReceiptsByClient[clientKey] && clientKey !== firstMissingClientKey) {
        setActiveReceiptClientKey(firstMissingClientKey)
        return
      }
      setActiveReceiptClientKey(clientKey)
    },
    [getFirstMissingReceiptClientKey, isCheckingCobro, isSavingPayment, selectedReceiptsByClient]
  )

  const storeReceiptForVenta = useCallback(
    (venta: TransferVentaResult, comprobante: SelectedComprobante) => {
      const clientKey = getVentaClientKey(venta)
      const nextReceipts = {
        ...selectedReceiptsByClient,
        [clientKey]: {
          comprobante,
          codCliente: venta.cod_cliente,
          nroLugarEntrega: venta.nro_lugar_entrega,
          sourceVentaKey: getVentaKey(venta)
        }
      }
      setSelectedReceiptsByClient(nextReceipts)

      const currentIndex = selectedReceiptClients.findIndex(client => client.key === clientKey)
      const nextMissingAfterCurrent =
        currentIndex >= 0
          ? selectedReceiptClients
              .slice(currentIndex + 1)
              .find(client => !nextReceipts[client.key])?.key ?? null
          : null
      setActiveReceiptClientKey(
        nextMissingAfterCurrent ?? getFirstMissingReceiptClientKey(nextReceipts) ?? clientKey
      )
    },
    [getFirstMissingReceiptClientKey, selectedReceiptClients, selectedReceiptsByClient]
  )

  const getEffectiveReceiptClientKey = useCallback(() => {
    const firstMissingClientKey = getFirstMissingReceiptClientKey()
    if (
      activeReceiptClientKey &&
      selectedReceiptClients.some(client => client.key === activeReceiptClientKey) &&
      (
        Boolean(selectedReceiptsByClient[activeReceiptClientKey]) ||
        activeReceiptClientKey === firstMissingClientKey ||
        firstMissingClientKey === null
      )
    ) {
      return activeReceiptClientKey
    }
    return firstMissingClientKey ?? selectedReceiptClients[0]?.key ?? null
  }, [
    activeReceiptClientKey,
    getFirstMissingReceiptClientKey,
    selectedReceiptClients,
    selectedReceiptsByClient
  ])

  const handleSelectReceiptVenta = useCallback(
    async (venta: TransferVentaResult) => {
      if (!areBillsConfirmed || isCheckingCobro || isSavingPayment) {
        return
      }

      const clientKey = getVentaClientKey(venta)
      if (clientKey !== getEffectiveReceiptClientKey()) {
        return
      }

      const comprobante = comprobanteFromVenta(venta)
      setActiveReceiptClientKey(clientKey)
      setIsCheckingCobro(true)
      setReplacementError(null)

      try {
        const exists = await checkCobroComprobante(comprobante)
        if (exists) {
          setPendingReplacementReceipt({
            clientKey,
            venta,
            originalLabel: buildComprobanteLabel(comprobante)
          })
          setReplacementError(null)
          return
        }

        storeReceiptForVenta(venta, comprobante)
      } catch (error) {
        console.error("No se pudo validar el comprobante en Cobros:", error)
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Error desconocido al validar comprobante."
        )
      } finally {
        setIsCheckingCobro(false)
      }
    },
    [
      areBillsConfirmed,
      checkCobroComprobante,
      getEffectiveReceiptClientKey,
      isCheckingCobro,
      isSavingPayment,
      storeReceiptForVenta
    ]
  )

  const handleConfirmReplacementComprobante = useCallback(
    async (comprobante: SelectedComprobante) => {
      if (!pendingReplacementReceipt || isCheckingCobro) {
        return
      }

      setIsCheckingCobro(true)
      setReplacementError(null)

      try {
        const exists = await checkCobroComprobante(comprobante)
        if (exists) {
          setReplacementError(
            `${buildComprobanteLabel(comprobante)} ya existe en Cobros. Ingrese otro comprobante.`
          )
          return
        }

        storeReceiptForVenta(pendingReplacementReceipt.venta, comprobante)
        setPendingReplacementReceipt(null)
        setReplacementError(null)
      } catch (error) {
        console.error("No se pudo validar el nuevo comprobante en Cobros:", error)
        setReplacementError(
          error instanceof Error
            ? error.message
            : "Error desconocido al validar comprobante."
        )
      } finally {
        setIsCheckingCobro(false)
      }
    },
    [
      checkCobroComprobante,
      isCheckingCobro,
      pendingReplacementReceipt,
      storeReceiptForVenta
    ]
  )

  const handleTogglePaymentVenta = useCallback(
    (venta: TransferVentaResult) => {
      if (isVentaBlocked(venta) || areBillsConfirmed) {
        return
      }

      setSelectedPaymentVentas(prev => {
        const key = getVentaKey(venta)
        const alreadySelected = prev.some(selected => getVentaKey(selected) === key)
        if (alreadySelected) {
          return prev.filter(selected => getVentaKey(selected) !== key)
        }

        const transferAmount = Number(identifiedDetailsTransfer?.monto)
        const availableAmount =
          (Number.isFinite(transferAmount) ? transferAmount : 0) +
          parseRetencionesInput(retencionesInput)
        const accumulated = prev.reduce((total, selected) => total + getVentaDebt(selected), 0)
        if (accumulated >= availableAmount) {
          return prev
        }

        return [...prev, venta]
      })
    },
    [areBillsConfirmed, identifiedDetailsTransfer, retencionesInput]
  )

  const closeIdentifiedDetailsModal = useCallback(() => {
    setIdentifiedDetailsTransfer(null)
    setTransferVentas([])
    setTransferVentaAddresses([])
    setSelectedPaymentVentas([])
    setSelectedReceiptsByClient({})
    setRetencionesInput("0")
    setAreBillsConfirmed(false)
    setActiveReceiptClientKey(null)
    setPendingReplacementReceipt(null)
    setReplacementError(null)
    setVentasError(null)
  }, [])

  const handleSavePayment = useCallback(async () => {
    if (
      !electronAPI?.applyTransferPayment ||
      !identifiedDetailsTransfer ||
      !areBillsConfirmed ||
      selectedPaymentVentas.length === 0 ||
      isSavingPayment
    ) {
      return
    }

    const retencionesAmount = parseRetencionesInput(retencionesInput)
    const receiptAssignments = selectedReceiptClients.map(client => {
      const receipt = selectedReceiptsByClient[client.key]
      const ventasForClient = selectedPaymentVentas.filter(
        venta => getVentaClientKey(venta) === client.key
      )

      return receipt
        ? {
            receiptComprobante: receipt.comprobante,
            receiptClient: {
              codCliente: receipt.codCliente,
              nroLugarEntrega: receipt.nroLugarEntrega
            },
            selectedVentas: ventasForClient.map(venta => ({
              tipoComprobante: toDisplayValue(venta.tipo_comprobante),
              prefijo: venta.prefijo,
              numero: venta.numero
            }))
          }
        : null
    })

    if (receiptAssignments.some(assignment => assignment === null)) {
      setErrorMessage("Seleccione un comprobante por cada cliente.")
      return
    }

    const completeReceiptAssignments = receiptAssignments.filter(
      (assignment): assignment is NonNullable<typeof assignment> => assignment !== null
    )
    const firstAssignment = completeReceiptAssignments[0]
    if (!firstAssignment) {
      setErrorMessage("Seleccione al menos un comprobante.")
      return
    }

    setIsCheckingCobro(true)
    setReplacementError(null)
    try {
      for (const client of selectedReceiptClients) {
        const receipt = selectedReceiptsByClient[client.key]
        if (!receipt) {
          continue
        }

        const exists = await checkCobroComprobante(receipt.comprobante)
        if (!exists) {
          continue
        }

        const replacementVenta =
          selectedPaymentVentas.find(venta => getVentaKey(venta) === receipt.sourceVentaKey) ??
          selectedPaymentVentas.find(venta => getVentaClientKey(venta) === client.key)
        setActiveReceiptClientKey(client.key)
        if (!replacementVenta) {
          setErrorMessage("No se encontro una factura para reemplazar el comprobante.")
          return
        }

        setPendingReplacementReceipt({
          clientKey: client.key,
          venta: replacementVenta,
          originalLabel: buildComprobanteLabel(receipt.comprobante)
        })
        setReplacementError(null)
        return
      }
    } catch (error) {
      console.error("No se pudo validar el comprobante en Cobros:", error)
      setErrorMessage(
        error instanceof Error ? error.message : "Error desconocido al validar comprobantes."
      )
      return
    } finally {
      setIsCheckingCobro(false)
    }

    setIsSavingPayment(true)
    setErrorMessage(null)

    try {
      const result: ApplyTransferPaymentResult = await electronAPI.applyTransferPayment({
        transferId: identifiedDetailsTransfer.id_transferencia,
        receiptComprobante: firstAssignment.receiptComprobante,
        receiptClient: firstAssignment.receiptClient,
        transferAmount: identifiedDetailsTransfer.monto,
        retenciones: retencionesAmount,
        selectedVentas: selectedPaymentVentas.map(venta => ({
          tipoComprobante: toDisplayValue(venta.tipo_comprobante),
          prefijo: venta.prefijo,
          numero: venta.numero
        })),
        receiptAssignments: completeReceiptAssignments
      })

      if (result.error) {
        throw new Error(result.details || result.error)
      }

      const appliedCount = result.inserted_cobros_aplicados ?? 0
      setStatusMessage(
        `Cobro guardado. ${appliedCount} aplicacion${appliedCount === 1 ? "" : "es"} registrada${appliedCount === 1 ? "" : "s"}.`
      )
      closeIdentifiedDetailsModal()
      void loadIdentifiedTransfers()
    } catch (error) {
      console.error("No se pudo guardar el cobro por transferencia:", error)
      setErrorMessage(
        error instanceof Error ? error.message : "Error desconocido al guardar cobro."
      )
    } finally {
      setIsSavingPayment(false)
    }
  }, [
    closeIdentifiedDetailsModal,
    checkCobroComprobante,
    electronAPI,
    identifiedDetailsTransfer,
    isSavingPayment,
    loadIdentifiedTransfers,
    areBillsConfirmed,
    selectedPaymentVentas,
    selectedReceiptClients,
    selectedReceiptsByClient,
    retencionesInput
  ])

  const isLoadingActiveTransfers =
    activeMode === "identified" ? isLoadingIdentifiedTransfers : isLoadingTransfers

  return (
    <>
      <StatusToasts statusMessage={statusMessage} errorMessage={errorMessage} />
      <div className="content test-view2-layout transfer-identification-layout">
        <div className="table-container loan-summary-panel">
          {isLoadingAddresses ? (
            <div className="table-status info">Cargando domicilios en segundo plano...</div>
          ) : null}
          {isLoadingActiveTransfers ? (
            <div className="table-status loading">Cargando transferencias...</div>
          ) : null}

          <div className="loan-cards">
            {activeMode === "unidentified" && transfers.length > 0 ? (
              transfers.map(transfer => {
                const isSelected = selectedTransfer?.id_transferencia === transfer.id_transferencia
                return (
                  <div
                    key={transfer.id_transferencia}
                    className={`loan-card transfer-identification-card${isSelected ? " expanded" : ""}`}
                  >
                    <button
                      type="button"
                      className="loan-card-header"
                      onClick={() => setSelectedTransfer(transfer)}
                      onDoubleClick={() => openAssignmentModal(transfer)}
                    >
                      <div className="loan-card-header-info">
                        <span className="loan-card-header-item">
                          <strong>Titular:</strong> {transfer.nombre_asociado || "Sin nombre"}
                        </span>
                        <span className="loan-card-header-item loan-card-header-item--numeric">
                          <strong>Monto:</strong> {formatAmount(transfer.monto)}
                        </span>
                        <span className="loan-card-header-item">
                          <strong>Fecha:</strong> {formatDate(transfer)}
                        </span>
                        <span className="loan-card-header-item transfer-identification-card__account">
                          <strong>CBU/CVU:</strong> {transfer.cvu_cbu}
                        </span>
                        {Number(transfer.transferencias_mismo_cvu ?? 0) > 1 ? (
                          <span className="loan-card-header-item">
                            <strong>Mismo CBU/CVU:</strong> {transfer.transferencias_mismo_cvu}
                          </span>
                        ) : null}
                      </div>
                    </button>
                    <button
                      type="button"
                      className="loan-card-indicator transfer-identification-card__assign"
                      onClick={() => openAssignmentModal(transfer)}
                    >
                      Asignar
                    </button>
                  </div>
                )
              })
            ) : activeMode === "identified" && identifiedTransfers.length > 0 ? (
              identifiedTransfers.map(transfer => {
                const isSelected =
                  selectedIdentifiedTransfer?.id_transferencia === transfer.id_transferencia
                return (
                  <div
                    key={transfer.id_transferencia}
                    className={`loan-card transfer-identification-card transfer-identification-card--identified${isSelected ? " expanded" : ""}`}
                  >
                    <button
                      type="button"
                      className="loan-card-header"
                      onClick={() => openIdentifiedDetailsModal(transfer)}
                    >
                      <div className="loan-card-header-info">
                        <span className="loan-card-header-item">
                          <strong>Titular:</strong> {transfer.nombre_asociado || "Sin nombre"}
                        </span>
                        <span className="loan-card-header-item loan-card-header-item--numeric">
                          <strong>Monto:</strong> {formatAmount(transfer.monto)}
                        </span>
                        <span className="loan-card-header-item">
                          <strong>Fecha:</strong> {formatDate(transfer)}
                        </span>
                        <span className="loan-card-header-item transfer-identification-card__address">
                          <strong>Domicilio:</strong>{" "}
                          {toDisplayValue(transfer.direccion) || "Sin domicilio cargado"}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="loan-card-indicator transfer-identification-card__assign"
                      onClick={() => openIdentifiedDetailsModal(transfer)}
                    >
                      Cargar
                    </button>
                  </div>
                )
              })
            ) : (
              <div className="loan-empty-state">
                {isLoadingActiveTransfers
                  ? "Cargando transferencias..."
                  : activeMode === "identified"
                    ? "No hay transferencias identificadas."
                    : "No hay transferencias sin identificar."}
              </div>
            )}
          </div>
        </div>

        <aside className="sidebar loan-actions">
          <div className="loan-actions__button-group">
            <span className="loan-actions__section-title">Acciones</span>
            {isAdmin ? (
              <div className="transfer-identification-mode-toggle">
                <button
                  type="button"
                  className={`fetch-button${activeMode === "unidentified" ? " fetch-button--active" : ""}`}
                  onClick={() => handleModeChange("unidentified")}
                  disabled={isAssigning}
                >
                  SIN IDENTIFICAR
                </button>
                <button
                  type="button"
                  className={`fetch-button${activeMode === "identified" ? " fetch-button--active" : ""}`}
                  onClick={() => handleModeChange("identified")}
                  disabled={isAssigning}
                >
                  IDENTIFICADAS
                </button>
              </div>
            ) : null}
            {isAdmin ? <div className="transfer-identification-actions-divider" aria-hidden="true" /> : null}
            <button
              className="fetch-button"
              type="button"
              onClick={handleRefresh}
              disabled={isLoadingActiveTransfers || isAssigning}
            >
              {isLoadingActiveTransfers ? "Cargando..." : "Actualizar"}
            </button>
            <button
              className="fetch-button action-button--confirm"
              type="button"
              onClick={() => setIsRetentionCobroOpen(true)}
              disabled={isLoadingAddresses || isAssigning}
            >
              COBRO CON RETENCION
            </button>
            {(isLoadingTransfers || isLoadingIdentifiedTransfers || isLoadingAddresses || isAssigning) ? (
              <span className="loan-actions__loading">
                {isAssigning ? "Asignando..." : "Procesando..."}
              </span>
            ) : null}
          </div>
          <div className="loan-actions__divider" aria-hidden="true" />
          <div className="loan-actions__button-group">
            <span className="loan-actions__section-title">Seleccion</span>
            {activeMode === "identified" && selectedIdentifiedTransfer ? (
              <div className="transfer-identification-selection">
                <span>{selectedIdentifiedTransfer.nombre_asociado || "Sin nombre"}</span>
                <strong>{formatAmount(selectedIdentifiedTransfer.monto)}</strong>
                <small>{formatDate(selectedIdentifiedTransfer)}</small>
                <small className="transfer-identification-selection__address">
                  Domicilio: {toDisplayValue(selectedIdentifiedTransfer.direccion) ||
                    "Sin domicilio cargado"}
                </small>
              </div>
            ) : activeMode === "unidentified" && selectedTransfer ? (
              <div className="transfer-identification-selection">
                <span>{selectedTransfer.nombre_asociado || "Sin nombre"}</span>
                <strong>{formatAmount(selectedTransfer.monto)}</strong>
                <small>{formatDate(selectedTransfer)}</small>
                <small>{selectedTransfer.cvu_cbu}</small>
              </div>
            ) : (
              <div className="transfer-identification-selection">
                <small>Seleccione una transferencia.</small>
              </div>
            )}
          </div>
        </aside>
      </div>

      {assignmentTransfer ? (
        <AssignmentModal
          transfer={assignmentTransfer}
          addresses={addresses}
          isAssigning={isAssigning}
          onCancel={() => {
            if (!isAssigning) {
              setAssignmentTransfer(null)
            }
          }}
          onAssign={handleAssign}
        />
      ) : null}

      {isRetentionCobroOpen ? (
        <RetentionCobroModal
          addresses={addresses}
          onCancel={() => setIsRetentionCobroOpen(false)}
          onSaved={message => {
            setIsRetentionCobroOpen(false)
            setStatusMessage(message)
          }}
        />
      ) : null}

      {identifiedDetailsTransfer ? (
        <IdentifiedDetailsModal
          transfer={identifiedDetailsTransfer}
          ventas={transferVentas}
          ventaAddresses={transferVentaAddresses}
          selectedPaymentVentas={selectedPaymentVentas}
          selectedReceiptsByClient={selectedReceiptsByClient}
          areBillsConfirmed={areBillsConfirmed}
          activeReceiptClientKey={activeReceiptClientKey}
          isCheckingCobro={isCheckingCobro}
          isSavingPayment={isSavingPayment}
          isLoadingVentas={isLoadingVentas}
          ventasError={ventasError}
          retencionesInput={retencionesInput}
          onCancel={closeIdentifiedDetailsModal}
          onTogglePaymentVenta={handleTogglePaymentVenta}
          onConfirmBillSelection={handleConfirmBillSelection}
          onEditBillSelection={handleEditBillSelection}
          onSelectReceiptClient={handleSelectReceiptClient}
          onSelectReceiptVenta={handleSelectReceiptVenta}
          onRetencionesChange={setRetencionesInput}
          onSavePayment={handleSavePayment}
        />
      ) : null}

      {pendingReplacementReceipt ? (
        <CobroComprobanteModal
          originalLabel={pendingReplacementReceipt.originalLabel}
          isChecking={isCheckingCobro}
          errorMessage={replacementError}
          onCancel={() => {
            if (!isCheckingCobro) {
              setPendingReplacementReceipt(null)
              setReplacementError(null)
            }
          }}
          onConfirm={handleConfirmReplacementComprobante}
        />
      ) : null}
    </>
  )
}
