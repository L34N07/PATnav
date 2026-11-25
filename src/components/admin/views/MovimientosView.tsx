import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type {
  MovimientosAccountState,
  MovimientosApiResult,
  MovimientosItem,
  MovimientosLocation,
  MovimientosPayload
} from "../../../global"
import { useAutoDismissMessage } from "../../../hooks/useAutoDismissMessage"
import StatusToasts from "../../StatusToasts"
import SpanishDateInput, { formatSpanishDate } from "../../SpanishDateInput"

const MODES = [
  { key: "movimiento", label: "Movimiento" },
  { key: "cobro", label: "Cobro" },
  { key: "venta-ci", label: "Venta CI" },
  { key: "venta-factura", label: "Venta con factura" },
  { key: "eliminar", label: "Eliminar movimiento" },
  { key: "nota-credito", label: "Nota de credito" }
] as const

type Mode = (typeof MODES)[number]["key"]
type AccountTone = "ventas" | "movimientos" | "cobros"

type Line = {
  codItem: string
  cantidad: string
  precio: string
  tasaIva: string
  fechaPeriodoAbono: string
}

const ERROR_MESSAGE_DURATION_MS = 5000
const SUCCESS_MESSAGE_DURATION_MS = 3000
const LOCAL_LAST_NUMBER_KEY_PREFIX = "patnav.movimientos.lastNumber"
const LEGACY_LOCAL_LAST_CI_KEY = "patnav.movimientos.lastCiUsed"
const DEFAULT_LAST_CI_USED = 465682
const CLIENT_SUGGESTION_LIMIT = 5
const CONTENT_ITEM_IDS = new Set(["1", "2"])
const DEFAULT_CONTENT_ITEM = "1"
const DEFAULT_EMPTY_CONTAINER_ITEM = "5"
const GLOBAL_ABONO_PERIOD_SUGGESTIONS = [
  { period: "2000-01-01", title: "Pinchado" },
  { period: "2001-01-01", title: "Mal Sabor" }
] as const

const todayIsoDate = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`
}

const toDisplay = (value: unknown) => String(value ?? "").trim()

const formatMoney = (value: unknown) => {
  const number = Number(value)
  return Number.isFinite(number)
    ? new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(number)
    : "-"
}

const normalizePrice = (value: string) => {
  const raw = value.replace(/[^0-9.,]/g, "")
  const separatorIndex = Math.max(raw.lastIndexOf(","), raw.lastIndexOf("."))
  if (separatorIndex < 0) return raw
  const integer = raw.slice(0, separatorIndex).replace(/[.,]/g, "")
  const decimal = raw.slice(separatorIndex + 1).replace(/[.,]/g, "")
  return `${integer || "0"}.${decimal}`
}

const movementLabel = (tipo: unknown, prefijo: unknown, numero: unknown) =>
  `${toDisplay(tipo)}/${toDisplay(prefijo)}-${toDisplay(numero)}`

const ventaIdentity = (venta: Record<string, unknown>) =>
  `${toDisplay(venta.tipo_comprobante)}/${toDisplay(venta.prefijo)}/${toDisplay(venta.numero)}`

const movementIdentity = (tipo: unknown, prefijo: unknown, numero: unknown, orden?: unknown) => {
  const base = `${toDisplay(tipo)}/${toDisplay(prefijo)}-${toDisplay(numero)}`
  return orden === undefined || orden === null || orden === "" ? base : `${base}/${toDisplay(orden)}`
}

const accountRowKey = (tone: AccountTone, row: Record<string, unknown>) => {
  if (tone === "cobros") {
    return `cobros:${toDisplay(row.tipo_comprobante_cobro)}/${toDisplay(row.prefijo_recibo)}/${toDisplay(row.numero_recibo)}`
  }
  if (tone === "movimientos") {
    return `movimientos:${movementIdentity(row.tipo_comprobante, row.prefijo_remito, row.numero_remito, row.nro_orden)}`
  }
  return `ventas:${ventaIdentity(row)}`
}

const accountRowMatchesCi = (tone: AccountTone, row: Record<string, unknown>, ciNumber: number | null) => {
  if (!ciNumber) {
    return false
  }
  if (tone === "movimientos") {
    return toDisplay(row.tipo_comprobante).toUpperCase() === "CI" && Number(row.numero_remito) === ciNumber
  }
  if (tone === "ventas") {
    return (
      Number(row.numero_ci) === ciNumber ||
      (toDisplay(row.tipo_comprobante).toUpperCase() === "CI" && Number(row.numero) === ciNumber)
    )
  }
  return (
    (toDisplay(row.tipo_comprobante_cobro).toUpperCase() === "CI" && Number(row.numero_recibo) === ciNumber) ||
    (toDisplay(row.aplicado_tipo).toUpperCase() === "CI" && Number(row.aplicado_numero) === ciNumber)
  )
}

const applicationRowKey = (row: Record<string, unknown>) =>
  `${accountRowKey("cobros", row)}:aplicado:${toDisplay(row.aplicado_tipo ?? row.tipo_comprobante)}/${toDisplay(row.aplicado_prefijo ?? row.prefijo)}/${toDisplay(row.aplicado_numero ?? row.numero)}`

const isAbonoVenta = (venta: Record<string, unknown>) => {
  const tipo = toDisplay(venta.tipo_comprobante).toUpperCase()
  const prefijo = Number(venta.prefijo)
  return /^F[ABC]$/.test(tipo) && (prefijo === 4 || prefijo === 7)
}

const emptyLine = (codItem = DEFAULT_CONTENT_ITEM): Line => ({
  codItem,
  cantidad: "1",
  precio: "",
  tasaIva: "21",
  fechaPeriodoAbono: ""
})

const defaultMovementLines = () => [
  emptyLine(DEFAULT_CONTENT_ITEM),
  emptyLine(DEFAULT_EMPTY_CONTAINER_ITEM)
]

const lineForPosition = (index: number) =>
  emptyLine(index % 2 === 0 ? DEFAULT_CONTENT_ITEM : DEFAULT_EMPTY_CONTAINER_ITEM)

const parsePositiveQuantity = (value: string) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

const lastNumberStorageKey = (tipoComprobante: "CI" | "RR") =>
  `${LOCAL_LAST_NUMBER_KEY_PREFIX}.${tipoComprobante}`

const readLocalLastNumber = (tipoComprobante: "CI" | "RR") => {
  if (typeof window === "undefined") {
    return tipoComprobante === "CI" ? DEFAULT_LAST_CI_USED : null
  }
  const storageKey = lastNumberStorageKey(tipoComprobante)
  const storedValue = window.localStorage.getItem(storageKey)
  const stored = Number(storedValue)
  if (Number.isFinite(stored) && stored > 0) {
    return stored
  }
  if (tipoComprobante === "CI") {
    const legacy = Number(window.localStorage.getItem(LEGACY_LOCAL_LAST_CI_KEY))
    const initial = Number.isFinite(legacy) && legacy > 0 ? legacy : DEFAULT_LAST_CI_USED
    window.localStorage.setItem(storageKey, String(initial))
    return initial
  }
  return null
}

const itemLabel = (item: MovimientosItem) =>
  `${item.cod_item} ${toDisplay(item.denom_corto || item.denominacion)}`.trim()

const locationTitle = (location: MovimientosLocation) =>
  toDisplay(location.razon_social || location.label)

const locationAddress = (location: MovimientosLocation) =>
  toDisplay(location.direccion)

const locationIdentity = (location: MovimientosLocation) =>
  `Cliente ${location.cod_cliente} / Punto ${location.nro_lugar_entrega}`

export default function MovimientosView() {
  const electronAPI = window.electronAPI
  const [mode, setMode] = useState<Mode>("movimiento")
  const [query, setQuery] = useState("")
  const [locations, setLocations] = useState<MovimientosLocation[]>([])
  const [selectedLocation, setSelectedLocation] = useState<MovimientosLocation | null>(null)
  const [itemsCatalog, setItemsCatalog] = useState<MovimientosItem[]>([])
  const [account, setAccount] = useState<MovimientosAccountState | null>(null)
  const [abonos, setAbonos] = useState<Array<Record<string, unknown>>>([])
  const [pendingVentas, setPendingVentas] = useState<Array<Record<string, unknown>>>([])
  const [creditInvoices, setCreditInvoices] = useState<Array<Record<string, unknown>>>([])
  const [selectedCreditInvoiceKey, setSelectedCreditInvoiceKey] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const [fecha, setFecha] = useState(todayIsoDate)
  const [fechaMovimiento, setFechaMovimiento] = useState(todayIsoDate)
  const [fechaReferencia, setFechaReferencia] = useState(todayIsoDate)
  const [tipoMovimiento, setTipoMovimiento] = useState<"CI" | "RR">("CI")
  const [tipoFactura, setTipoFactura] = useState<"FA" | "FB">("FA")
  const [tipoNotaCredito, setTipoNotaCredito] = useState<"FA" | "FB">("FA")
  const [prefijoNotaCredito, setPrefijoNotaCredito] = useState("7")
  const [numeroNotaCredito, setNumeroNotaCredito] = useState("")
  const [prefijoRr, setPrefijoRr] = useState("")
  const [numero, setNumero] = useState("")
  const [numeroCi, setNumeroCi] = useState("")
  const [importeCobro, setImporteCobro] = useState("")
  const [selectedCobroVentaKeys, setSelectedCobroVentaKeys] = useState<string[]>([])
  const [cobroReceiptMode, setCobroReceiptMode] = useState<"CI" | "venta">("CI")
  const [selectedCobroReceiptKey, setSelectedCobroReceiptKey] = useState("")
  const [lines, setLines] = useState<Line[]>(defaultMovementLines)
  const [envaseVacioItem, setEnvaseVacioItem] = useState("5")
  const [envaseVacioCantidad, setEnvaseVacioCantidad] = useState("")
  const [suggestedNumber, setSuggestedNumber] = useState<number | null>(null)
  const [confirmFiscalSave, setConfirmFiscalSave] = useState(false)
  const [confirmCreditNote, setConfirmCreditNote] = useState(false)
  const [abonoPairCursor, setAbonoPairCursor] = useState(0)
  const [savedRowKeys, setSavedRowKeys] = useState<string[]>([])
  const [deletePreview, setDeletePreview] = useState<Record<string, unknown> | null>(null)
  const [deletePreviewTarget, setDeletePreviewTarget] = useState<string | null>(null)
  const [deletePreviewLoading, setDeletePreviewLoading] = useState(false)
  const deletePreviewInFlight = useRef(false)
  const [deleteAll, setDeleteAll] = useState(true)
  const [deleteTypes, setDeleteTypes] = useState<Array<"ventas" | "movimientos" | "cobros">>([])
  const deleteCategories = useMemo<Array<"ventas" | "movimientos" | "cobros">>(
    () => deleteAll ? ["ventas", "movimientos", "cobros"] : deleteTypes,
    [deleteAll, deleteTypes]
  )
  const [ventaDetail, setVentaDetail] = useState<{
    venta: Record<string, unknown>
    items: Array<Record<string, unknown>>
  } | null>(null)
  const ventaDetailRequestId = useRef(0)
  const lastNumberTarget = useRef<string | null>(null)
  const abonoRequestId = useRef(0)

  useAutoDismissMessage(statusMessage, setStatusMessage, SUCCESS_MESSAGE_DURATION_MS)
  useAutoDismissMessage(errorMessage, setErrorMessage, ERROR_MESSAGE_DURATION_MS)

  const markSavedRows = useCallback((keys: Array<string | null | undefined>) => {
    setSavedRowKeys([...new Set(keys.filter((key): key is string => Boolean(key)))])
  }, [])

  const savedMovementKeys = (
    result: Record<string, unknown>,
    tipo: string,
    prefijo: string | number,
    numeroMovimiento: string,
    itemCount: number
  ) => {
    const firstOrder = Number(result.previous_last_movement_order || 0) + 1
    return Array.from({ length: itemCount }, (_, index) =>
      `movimientos:${movementIdentity(tipo, prefijo, numeroMovimiento, firstOrder + index)}`
    )
  }

  useEffect(() => {
    if (!savedRowKeys.length) {
      return
    }
    const timeout = window.setTimeout(() => setSavedRowKeys([]), 2400)
    return () => window.clearTimeout(timeout)
  }, [savedRowKeys])

  const selectedIdentity = useMemo(
    () =>
      selectedLocation
        ? {
            codCliente: selectedLocation.cod_cliente,
            nroLugarEntrega: selectedLocation.nro_lugar_entrega
          }
        : null,
    [selectedLocation]
  )

  const activeCiNumber = useMemo(() => {
    const raw = mode === "movimiento" || (mode === "cobro" && cobroReceiptMode === "CI")
      ? numero
      : mode === "venta-ci" || mode === "venta-factura"
        ? numeroCi
        : ""
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  }, [cobroReceiptMode, mode, numero, numeroCi])

  const selectedAbonoPeriods = useMemo(() => {
    if (mode !== "movimiento") {
      return []
    }
    return [...new Set(lines.map(line => toDisplay(line.fechaPeriodoAbono)).filter(Boolean))].slice(0, 4)
  }, [lines, mode])

  const cobroVentaKey = (venta: Record<string, unknown>) =>
    `${toDisplay(venta.tipo_comprobante)}/${toDisplay(venta.prefijo)}/${toDisplay(venta.numero)}`

  const cobroSaldo = (venta: Record<string, unknown>) => {
    const saldo = Number(venta.saldo)
    return Number.isFinite(saldo) ? saldo : 0
  }

  const selectedCobroVentas = useMemo(
    () => pendingVentas.filter(venta => selectedCobroVentaKeys.includes(cobroVentaKey(venta))),
    [pendingVentas, selectedCobroVentaKeys]
  )

  const selectedCobroReceiptVenta = useMemo(
    () => pendingVentas.find(venta => cobroVentaKey(venta) === selectedCobroReceiptKey) || null,
    [pendingVentas, selectedCobroReceiptKey]
  )

  const cobroImporte = Number(importeCobro)
  const cobroSelectedTotal = useMemo(
    () => selectedCobroVentas.reduce((total, venta) => total + cobroSaldo(venta), 0),
    [selectedCobroVentas]
  )

  const cobroAplicaciones = useMemo(() => {
    let remaining = Number.isFinite(cobroImporte) && cobroImporte > 0 ? cobroImporte : 0
    return [...selectedCobroVentas]
      .sort((left, right) => {
        const leftDate = toDisplay(left.fecha_vencimiento || left.fecha)
        const rightDate = toDisplay(right.fecha_vencimiento || right.fecha)
        return leftDate.localeCompare(rightDate) || cobroVentaKey(left).localeCompare(cobroVentaKey(right))
      })
      .map(venta => {
        const saldo = cobroSaldo(venta)
        const aplicado = Math.min(saldo, remaining)
        remaining -= aplicado
        return { venta, saldo, aplicado }
      })
  }, [cobroImporte, selectedCobroVentas])

  const cobroSinAplicar = Math.max(0, cobroImporte - cobroSelectedTotal)

  const selectedCreditInvoice = useMemo(
    () => creditInvoices.find(invoice =>
      `${invoice.tipo_comprobante}/${invoice.prefijo}/${invoice.numero}` === selectedCreditInvoiceKey
    ) || null,
    [creditInvoices, selectedCreditInvoiceKey]
  )

  const previewRowKeys = useMemo(() => {
    const keys = new Set<string>()
    if (mode === "cobro") {
      selectedCobroVentas.forEach(venta => keys.add(accountRowKey("ventas", venta)))
      if (selectedCobroReceiptVenta) keys.add(accountRowKey("ventas", selectedCobroReceiptVenta))
    }
    if (mode === "nota-credito" && selectedCreditInvoice) {
      keys.add(accountRowKey("ventas", selectedCreditInvoice))
    }
    if (mode === "eliminar" && deletePreview?.movement) {
      const movement = deletePreview.movement as Record<string, unknown>
      const rows = (key: string) => Array.isArray(deletePreview[key]) ? deletePreview[key] as Array<Record<string, unknown>> : []
      rows("items").forEach(item => keys.add(accountRowKey("movimientos", { ...movement, ...item })))
      rows("linkedVentas").forEach(venta => keys.add(accountRowKey("ventas", venta)))
      rows("receipts").forEach(receipt => keys.add(accountRowKey("cobros", receipt)))
      rows("applications").forEach(application => keys.add(applicationRowKey(application)))
    }
    return [...keys]
  }, [deletePreview, mode, selectedCobroReceiptVenta, selectedCobroVentas, selectedCreditInvoice])

  const availableItems = useMemo(
    () => itemsCatalog.filter(item => [1, 2, 5, 6].includes(Number(item.cod_item))),
    [itemsCatalog]
  )
  const saleItems = useMemo(
    () => itemsCatalog.filter(item => [1, 2].includes(Number(item.cod_item))),
    [itemsCatalog]
  )

  const numberTarget = useMemo(() => {
    if (mode === "eliminar" || mode === "nota-credito") {
      return null
    }
    if (mode === "movimiento") {
      return {
        tipoComprobante: tipoMovimiento,
        prefijo: tipoMovimiento === "CI" ? 0 : prefijoRr,
        field: "numero" as const
      }
    }
    if (mode === "cobro" && cobroReceiptMode === "CI") {
      return { tipoComprobante: "CI", prefijo: 0, field: "numero" as const }
    }
    if (mode === "venta-ci" || mode === "venta-factura") {
      return { tipoComprobante: "CI", prefijo: 0, field: "numeroCi" as const }
    }
    return null
  }, [cobroReceiptMode, mode, prefijoRr, tipoMovimiento])
  const numberTargetKey = numberTarget
    ? `${numberTarget.tipoComprobante}/${numberTarget.prefijo}`
    : null

  const requiresClient = true
  const canOperate = !isLoading && (!requiresClient || Boolean(selectedLocation))
  const deleteTarget = useMemo(() => {
    if (mode !== "eliminar" || !selectedIdentity || !deleteCategories.length) {
      return null
    }
    const cleanNumber = String(numero || "").replace(/\D/g, "")
    const cleanPrefix = tipoMovimiento === "CI" ? "0" : String(prefijoRr || "").trim()
    return cleanNumber && cleanPrefix
      ? `${tipoMovimiento}/${cleanPrefix}/${cleanNumber}/${selectedIdentity.codCliente}/${selectedIdentity.nroLugarEntrega}/${deleteCategories.join(",")}`
      : null
  }, [mode, numero, prefijoRr, selectedIdentity, tipoMovimiento, deleteCategories])
  const deletePreviewReady = Boolean(
    deletePreview &&
      deletePreviewTarget === deleteTarget &&
      !deletePreview.error &&
      !deletePreview.blocked
  )

  const payloadBase = useCallback((): MovimientosPayload => {
    if (!selectedIdentity) {
      throw new Error("Seleccione cliente y punto.")
    }
    return {
      environment: "produccion",
      codCliente: selectedIdentity.codCliente,
      nroLugarEntrega: selectedIdentity.nroLugarEntrega,
      fecha
    }
  }, [fecha, selectedIdentity])

  const handleResponse = async <T,>(promise: Promise<MovimientosApiResult<T>>) => {
    const response = await promise
    if (response.error) {
      throw new Error(response.details || response.error)
    }
    return response.result as T
  }

  const refreshAccount = useCallback(async () => {
    if (!selectedIdentity || !electronAPI?.movimientosAccountState) {
      return
    }
    const result = await handleResponse(
      electronAPI.movimientosAccountState({
        environment: "produccion",
        ...selectedIdentity,
        limit: 30
      } as MovimientosPayload)
    )
    setAccount(result)
  }, [electronAPI, selectedIdentity])

  const refreshPendingVentas = useCallback(async () => {
    if (!selectedIdentity) {
      return
    }
    const base = { environment: "produccion", ...selectedIdentity, limit: 25 }
    if (electronAPI?.movimientosPendingVentas) {
      const result = await handleResponse(electronAPI.movimientosPendingVentas(base as MovimientosPayload))
      setPendingVentas(result as Array<Record<string, unknown>>)
    }
  }, [electronAPI, selectedIdentity])

  const refreshAbonos = useCallback(async () => {
    if (!selectedIdentity || !electronAPI?.movimientosAvailableAbonos) {
      setAbonos([])
      return
    }
    const requestId = ++abonoRequestId.current
    const result = await handleResponse(
      electronAPI.movimientosAvailableAbonos({
        environment: "produccion",
        ...selectedIdentity,
        fechaReferencia
      } as MovimientosPayload)
    )
    if (requestId === abonoRequestId.current) {
      setAbonos(result as Array<Record<string, unknown>>)
    }
  }, [electronAPI, fechaReferencia, selectedIdentity])

  const refreshCreditInvoices = useCallback(async () => {
    if (!selectedIdentity || !electronAPI?.movimientosCreditInvoices) {
      setCreditInvoices([])
      return
    }
    const result = await handleResponse(
      electronAPI.movimientosCreditInvoices({
        environment: "produccion",
        ...selectedIdentity
      } as MovimientosPayload)
    )
    setCreditInvoices(result as Array<Record<string, unknown>>)
  }, [electronAPI, selectedIdentity])

  const refreshAuxiliaryData = useCallback(async () => {
    if (mode === "eliminar") {
      await refreshAccount()
      return
    }
    await Promise.all([refreshAccount(), refreshPendingVentas(), refreshAbonos(), refreshCreditInvoices()])
  }, [mode, refreshAbonos, refreshAccount, refreshCreditInvoices, refreshPendingVentas])

  const openVentaDetail = useCallback(async (venta: Record<string, unknown>) => {
    if (!electronAPI?.movimientosVentaItems) {
      setErrorMessage("Detalle de ventas no disponible.")
      return
    }
    const requestId = ++ventaDetailRequestId.current
    setErrorMessage(null)
    try {
      const items = await handleResponse<Array<Record<string, unknown>>>(
        electronAPI.movimientosVentaItems({
          environment: "produccion",
          tipoComprobante: toDisplay(venta.tipo_comprobante),
          prefijo: toDisplay(venta.prefijo),
          numero: toDisplay(venta.numero)
        })
      )
      if (requestId === ventaDetailRequestId.current) {
        setVentaDetail({ venta, items })
      }
    } catch (error) {
      if (requestId === ventaDetailRequestId.current) {
        setErrorMessage(error instanceof Error ? error.message : "No se pudo cargar el detalle de la venta.")
      }
    }
  }, [electronAPI])

  const closeVentaDetail = useCallback(() => {
    ventaDetailRequestId.current += 1
    setVentaDetail(null)
  }, [])

  useEffect(() => {
    if (!electronAPI?.movimientosInitialData) {
      return
    }
    handleResponse(electronAPI.movimientosInitialData({ environment: "produccion" }))
      .then(result => {
        const data = result as { items?: MovimientosItem[] }
        setItemsCatalog(data.items ?? [])
        const suggested = String((readLocalLastNumber("CI") || DEFAULT_LAST_CI_USED) + 1)
        setNumero(current => current || suggested)
        setNumeroCi(current => current || suggested)
      })
      .catch(error => setErrorMessage(error instanceof Error ? error.message : "No se pudo cargar datos iniciales."))
  }, [electronAPI])

  useEffect(() => {
    if (!numberTarget || !numberTargetKey) {
      setSuggestedNumber(null)
      return
    }
    const previous = readLocalLastNumber(numberTarget.tipoComprobante)
    const next = previous ? previous + 1 : null
    setSuggestedNumber(next)

    if (lastNumberTarget.current !== numberTargetKey) {
      lastNumberTarget.current = numberTargetKey
      if (numberTarget.field === "numero") {
        setNumero(next ? String(next) : "")
      } else {
        setNumeroCi(next ? String(next) : "")
      }
    }
  }, [numberTarget, numberTargetKey])

  useEffect(() => {
    if (!electronAPI?.movimientosSearchLocations) {
      return
    }
    const trimmedQuery = query.trim()
    if (selectedLocation && trimmedQuery === locationTitle(selectedLocation)) {
      setLocations([])
      return
    }
    if (trimmedQuery.length < 2) {
      setLocations([])
      return
    }

    const timeout = window.setTimeout(() => {
      electronAPI
        .movimientosSearchLocations({ environment: "produccion", query: trimmedQuery, limit: CLIENT_SUGGESTION_LIMIT })
        .then(response => {
          if (response.error) {
            throw new Error(response.details || response.error)
          }
          if (selectedLocation && trimmedQuery === locationTitle(selectedLocation)) {
            setLocations([])
            return
          }
          setLocations(response.result ?? [])
        })
        .catch(error => setErrorMessage(error instanceof Error ? error.message : "No se pudo buscar clientes."))
    }, 220)
    return () => window.clearTimeout(timeout)
  }, [electronAPI, query, selectedLocation])

  useEffect(() => {
    setDeletePreview(null)
    setDeletePreviewTarget(null)
    setDeletePreviewLoading(Boolean(deleteTarget && selectedIdentity && electronAPI?.movimientosPreviewDelete))
    if (!deleteTarget || !selectedIdentity || !electronAPI?.movimientosPreviewDelete) {
      return
    }

    const cleanNumber = String(numero || "").replace(/\D/g, "")
    const cleanPrefix = tipoMovimiento === "CI" ? "0" : String(prefijoRr || "").trim()

    let cancelled = false
    let timeout: number
    const loadPreview = () => {
      if (cancelled) return
      if (deletePreviewInFlight.current) {
        timeout = window.setTimeout(loadPreview, 50)
        return
      }
      deletePreviewInFlight.current = true
      electronAPI
        .movimientosPreviewDelete({
          environment: "produccion",
          tipoComprobante: tipoMovimiento,
          prefijo: cleanPrefix,
          numero: cleanNumber,
          deleteCategories,
          ...selectedIdentity
        })
        .then(response => {
          if (cancelled) return
          if (response.error) {
            setDeletePreview({ error: response.details || response.error })
            setDeletePreviewTarget(deleteTarget)
            return
          }
          setDeletePreview((response.result as Record<string, unknown>) || null)
          setDeletePreviewTarget(deleteTarget)
        })
        .catch(error => {
          if (!cancelled) {
            setDeletePreview({ error: error instanceof Error ? error.message : "No se pudo buscar el movimiento." })
            setDeletePreviewTarget(deleteTarget)
          }
        })
        .finally(() => {
          deletePreviewInFlight.current = false
          if (!cancelled) setDeletePreviewLoading(false)
        })
    }
    timeout = window.setTimeout(loadPreview, 160)

    return () => {
      cancelled = true
      window.clearTimeout(timeout)
    }
  }, [deleteTarget, electronAPI, numero, prefijoRr, selectedIdentity, tipoMovimiento, deleteCategories])

  useEffect(() => {
    refreshAccount().catch(error =>
      setErrorMessage(error instanceof Error ? error.message : "No se pudo actualizar la cuenta.")
    )
  }, [refreshAccount])

  useEffect(() => {
    if (mode !== "cobro") return
    refreshPendingVentas().catch(error =>
      setErrorMessage(error instanceof Error ? error.message : "No se pudieron cargar las ventas pendientes.")
    )
  }, [mode, refreshPendingVentas])

  useEffect(() => {
    const fiscalType = toDisplay(selectedLocation?.tipofactura).toUpperCase()
    if (fiscalType === "A") {
      setTipoFactura("FA")
    }
    if (fiscalType === "B") {
      setTipoFactura("FB")
    }
  }, [selectedLocation])

  useEffect(() => {
    abonoRequestId.current += 1
    setAbonoPairCursor(0)
    setAbonos([])
  }, [selectedLocation?.cod_cliente, selectedLocation?.nro_lugar_entrega])

  useEffect(() => {
    if (mode !== "movimiento") return
    refreshAbonos().catch(error =>
      setErrorMessage(error instanceof Error ? error.message : "No se pudo actualizar abonos.")
    )
  }, [mode, refreshAbonos])

  useEffect(() => {
    if (mode !== "nota-credito") return
    setSelectedCreditInvoiceKey("")
    setNumeroNotaCredito("")
    refreshCreditInvoices().catch(error =>
      setErrorMessage(error instanceof Error ? error.message : "No se pudieron cargar las facturas del cliente.")
    )
  }, [mode, refreshCreditInvoices])

  useEffect(() => {
    setSelectedCobroVentaKeys([])
    setSelectedCobroReceiptKey("")
  }, [selectedIdentity?.codCliente, selectedIdentity?.nroLugarEntrega])

  useEffect(() => {
    ventaDetailRequestId.current += 1
    setVentaDetail(null)
  }, [selectedIdentity?.codCliente, selectedIdentity?.nroLugarEntrega])

  const buildLines = () =>
    lines.map(line => ({
      codItem: line.codItem,
      cantidad: line.cantidad,
      precio: line.precio || getCatalogItem(line.codItem)?.precio || 0,
      tasaIva: line.tasaIva || getCatalogItem(line.codItem)?.tasa_iva || 21,
      litrosAbonados: getCatalogItem(line.codItem)?.litros_abonados || 0,
      fechaPeriodoAbono: mode === "movimiento" ? line.fechaPeriodoAbono || undefined : undefined
    }))

  const buildSaleMovementLines = () => {
    const movementLines = [...buildLines()]
    const envases = parsePositiveQuantity(envaseVacioCantidad)
    if (envases > 0) {
      movementLines.push({
        codItem: envaseVacioItem,
        cantidad: String(envases),
        precio: 0,
        tasaIva: getCatalogItem(envaseVacioItem)?.tasa_iva || 21,
        litrosAbonados: 0,
        envaseVacio: true
      })
    }
    return movementLines
  }

  const rememberLocalNumber = (tipoComprobante: "CI" | "RR", value: unknown) => {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) {
      window.localStorage.setItem(lastNumberStorageKey(tipoComprobante), String(parsed))
      if (numberTarget?.tipoComprobante === tipoComprobante) {
        setSuggestedNumber(parsed + 1)
      }
    }
  }

  const getCatalogItem = (codItem: string) =>
    itemsCatalog.find(item => String(item.cod_item) === String(codItem))

  const suggestedSalePrice = useCallback((codItem: string) => {
    const locationPrice =
      codItem === "1"
        ? selectedLocation?.precio_item_1
        : codItem === "2"
          ? selectedLocation?.precio_item_2
          : null
    const listPrice = locationPrice === null || locationPrice === undefined || locationPrice === ""
      ? Number.NaN
      : Number(locationPrice)
    if (Number.isFinite(listPrice) && listPrice >= 0) {
      return String(listPrice)
    }

    const listOnePrice = getCatalogItem(codItem)?.precio_lista_1
    const defaultListPrice = listOnePrice === null || listOnePrice === undefined || listOnePrice === ""
      ? Number.NaN
      : Number(listOnePrice)
    if (Number.isFinite(defaultListPrice) && defaultListPrice >= 0) {
      return String(defaultListPrice)
    }

    const catalogPrice = Number(getCatalogItem(codItem)?.precio)
    return Number.isFinite(catalogPrice) && catalogPrice >= 0 ? String(catalogPrice) : ""
  }, [itemsCatalog, selectedLocation])

  const buildPayload = (includeConfirmation = false): MovimientosPayload => {
    if (mode === "nota-credito") {
      return {
        environment: "produccion",
        mode,
        tipoComprobante: tipoNotaCredito,
        prefijo: prefijoNotaCredito,
        numero: numeroNotaCredito,
        fecha,
        representada: "20220334857",
        confirmation:
          includeConfirmation && confirmCreditNote ? "AUTORIZAR_NC_Y_GUARDAR" : undefined
      }
    }

    const base = payloadBase()

    if (mode === "movimiento") {
      return {
        ...base,
        mode,
        tipoComprobante: tipoMovimiento,
        prefijo: tipoMovimiento === "CI" ? 0 : prefijoRr,
        numero,
        fechaReferencia,
        items: buildLines()
      }
    }

    if (mode === "cobro") {
      throw new Error("Los cobros se guardan mediante la aplicacion multiple.")
    }

    if (mode === "venta-ci") {
      return {
        ...base,
        mode,
        numeroCi,
        items: buildLines(),
        movItems: buildSaleMovementLines()
      }
    }

    if (mode === "venta-factura") {
      return {
        ...base,
        mode,
        tipoComprobante: tipoFactura,
        numeroCi,
        fechaMovimiento,
        representada: "20220334857",
        items: buildLines(),
        movItems: buildSaleMovementLines(),
        confirmation: includeConfirmation && confirmFiscalSave ? "AUTORIZAR_Y_GUARDAR" : undefined
      }
    }

    return {
      ...base,
      mode: "movimiento"
    }
  }

  const runSave = async () => {
    setErrorMessage(null)
    setStatusMessage(null)
    setIsLoading(true)
    try {
      let savedKeys: Array<string | null | undefined> = []
      let deletedSummary = ""
      if (mode === "eliminar") {
        if (!selectedIdentity) {
          throw new Error("Seleccione el cliente y punto del movimiento a eliminar.")
        }
        if (!electronAPI?.movimientosDelete) {
          throw new Error("Servicio de eliminacion no disponible.")
        }
        if (!deletePreviewReady || !deletePreview) {
          throw new Error("Espere la verificacion del movimiento a eliminar.")
        }
        if (deletePreview.error) {
          throw new Error(toDisplay(deletePreview.error))
        }
        if (deletePreview.blocked) {
          throw new Error(toDisplay(deletePreview.blockReason) || "Este movimiento no se puede eliminar.")
        }
        const result = await handleResponse(
          electronAPI.movimientosDelete({
            environment: "produccion",
            tipoComprobante: tipoMovimiento,
            prefijo: tipoMovimiento === "CI" ? 0 : prefijoRr,
            numero,
            deleteCategories,
            ...selectedIdentity
          })
        )
        deletedSummary = `Eliminados: ${Number(result.movfisicos_eliminados || 0)} movimientos, ${Number(result.ventas_eliminadas || 0)} ventas, ${Number(result.cobros_eliminados || 0)} cobros y ${Number(result.cobros_aplicados_eliminados || 0)} aplicaciones.`
        setDeletePreview(null)
        setDeletePreviewTarget(null)
      } else {
        if (mode === "cobro") {
          if (!electronAPI?.applyTransferPayment || !selectedIdentity) {
            throw new Error("Servicio de aplicacion de cobros no disponible.")
          }
          if (!selectedCobroVentas.length) {
            throw new Error("Seleccione al menos una factura a cobrar.")
          }
          if (!Number.isFinite(cobroImporte) || cobroImporte <= 0) {
            throw new Error("Ingrese un importe de cobro valido.")
          }
          if (cobroSinAplicar > 0.05) {
            throw new Error("El importe supera el saldo de las facturas seleccionadas.")
          }
          const receipt = cobroReceiptMode === "CI"
            ? { tipoComprobante: "CI", prefijo: 0, numero }
            : selectedCobroReceiptVenta
              ? {
                  tipoComprobante: toDisplay(selectedCobroReceiptVenta.tipo_comprobante),
                  prefijo: toDisplay(selectedCobroReceiptVenta.prefijo),
                  numero: toDisplay(selectedCobroReceiptVenta.numero)
                }
              : null
          if (!receipt || (cobroReceiptMode === "CI" && !/^\d+$/.test(numero))) {
            throw new Error(cobroReceiptMode === "CI" ? "Ingrese el numero de CI del cobro." : "Seleccione la factura que identifica el cobro.")
          }
          const result = await electronAPI.applyTransferPayment({
            receiptComprobante: receipt,
            receiptClient: selectedIdentity,
            transferAmount: cobroImporte,
            retenciones: 0,
            receiptDate: fecha,
            selectedVentas: selectedCobroVentas.map(venta => ({
              tipoComprobante: toDisplay(venta.tipo_comprobante),
              prefijo: toDisplay(venta.prefijo),
              numero: toDisplay(venta.numero)
            }))
          })
          if (result.error) {
            throw new Error(result.details || result.error)
          }
          if (cobroReceiptMode === "CI") {
            rememberLocalNumber("CI", numero)
          }
          savedKeys = [
            `cobros:${receipt.tipoComprobante}/${receipt.prefijo}/${receipt.numero}`,
            ...selectedCobroVentas.map(venta => accountRowKey("ventas", venta))
          ]
          setImporteCobro("")
          setSelectedCobroVentaKeys([])
          setSelectedCobroReceiptKey("")
          const applied = result.inserted_cobros_aplicados ?? 0
          setStatusMessage(`Cobro guardado con ${applied} aplicacion${applied === 1 ? "" : "es"}.`)
          await refreshAuxiliaryData()
          markSavedRows(savedKeys)
          return
        }
        if (!electronAPI?.movimientosSave) {
          throw new Error("Servicio de guardado no disponible.")
        }
        const result = await handleResponse(electronAPI.movimientosSave(buildPayload(true)))
        if (mode === "venta-factura" && result.status !== "ok") {
          if (result.status === "arca_authorized_db_failed") {
            const arca = (result.arca as { response?: { cbteNro?: number | string; cbteTipo?: number | string } } | undefined)?.response
            const label = arca?.cbteNro ? ` (${tipoFactura}/8-${arca.cbteNro})` : ""
            throw new Error(`ARCA autorizo la factura${label}, pero NAVIERA no pudo guardarla. No se emitira otra automaticamente.`)
          }
          const arca = (result.arca as { response?: { observaciones?: Array<{ msg?: string }>; errores?: Array<{ msg?: string }> } } | undefined)?.response
          const details = [...(arca?.observaciones || []), ...(arca?.errores || [])]
            .map(issue => issue.msg)
            .filter(Boolean)
            .join(" ")
          throw new Error(details || "ARCA no autorizo la factura; no se guardo nada en NAVIERA.")
        }
        if (mode === "nota-credito" && result.status !== "ok") {
          if (result.status === "arca_authorized_db_failed") {
            const credit = result.credit as { tipoComprobante?: string; prefijo?: number | string; numero?: number | string } | undefined
            const creditLabel = credit?.tipoComprobante && credit?.numero
              ? ` ${credit.tipoComprobante}/${credit.prefijo}-${credit.numero}`
              : ""
            throw new Error(`ARCA autorizo la NC${creditLabel}, pero NAVIERA no pudo registrarla. No se emitira otra automaticamente.`)
          }
          const arca = (result.arca as { response?: { observaciones?: Array<{ msg?: string }>; errores?: Array<{ msg?: string }> } } | undefined)?.response
          const details = [...(arca?.observaciones || []), ...(arca?.errores || [])]
            .map(issue => issue.msg)
            .filter(Boolean)
            .join(" ")
          throw new Error(result.localError || details || "ARCA no autorizo la nota de credito.")
        }
        if (mode === "movimiento") {
          savedKeys = savedMovementKeys(
            result,
            tipoMovimiento,
            tipoMovimiento === "CI" ? 0 : prefijoRr,
            numero,
            buildLines().filter(item => Number(item.cantidad) !== 0).length
          )
        }
        if (mode === "venta-ci") {
          savedKeys = [
            `ventas:CI/0/${numeroCi}`,
            ...savedMovementKeys(
              result,
              "CI",
              0,
              numeroCi,
              buildSaleMovementLines().filter(item => Number(item.cantidad) !== 0).length
            )
          ]
        }
        if (mode === "venta-factura") {
          const saved = (result.saved as Record<string, unknown> | undefined) || {}
          const tipo = toDisplay(saved.tipo_comprobante) || tipoFactura
          const prefijo = toDisplay(saved.prefijo) || "8"
          const numeroFactura = toDisplay(saved.numero)
          savedKeys = [
            numeroFactura ? `ventas:${tipo}/${prefijo}/${numeroFactura}` : null,
            ...savedMovementKeys(
              saved,
              "CI",
              0,
              numeroCi,
              buildSaleMovementLines().filter(item => Number(item.cantidad) !== 0).length
            )
          ]
        }
        if (mode === "nota-credito") {
          const credit = (result.credit as { tipoComprobante?: string; prefijo?: number | string; numero?: number | string } | undefined)
          savedKeys = [
            credit?.tipoComprobante && credit?.numero
              ? `ventas:${credit.tipoComprobante}/${credit.prefijo}/${credit.numero}`
              : null
          ]
        }
        if (mode === "movimiento" && tipoMovimiento === "CI") {
          rememberLocalNumber("CI", numero)
        }
        if (mode === "movimiento" && tipoMovimiento === "RR") {
          rememberLocalNumber("RR", numero)
        }
        if (mode === "cobro") {
          rememberLocalNumber("CI", numero)
        }
        if (mode === "venta-ci" || mode === "venta-factura") {
          rememberLocalNumber("CI", numeroCi)
        }
      }
      setStatusMessage(
        mode === "nota-credito"
          ? "Nota de credito autorizada y factura transformada."
          : mode === "eliminar"
            ? deletedSummary
            : "Operacion guardada."
      )
      await refreshAuxiliaryData()
      markSavedRows(savedKeys)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo guardar.")
    } finally {
      setIsLoading(false)
    }
  }

  const updateLine = (index: number, field: keyof Line, value: string) => {
    setLines(current =>
      current.map((line, lineIndex) => {
        if (lineIndex !== index) {
          return line
        }
        const next = { ...line, [field]: value }
        if (field === "codItem") {
          const catalogItem = getCatalogItem(value)
          next.precio = (mode === "venta-ci" || mode === "venta-factura")
            ? suggestedSalePrice(value)
            : catalogItem?.precio ? String(catalogItem.precio) : next.precio
          next.tasaIva = catalogItem?.tasa_iva ? String(catalogItem.tasa_iva) : next.tasaIva
        }
        return next
      })
    )
  }

  const showItemLines = mode !== "cobro" && mode !== "eliminar" && mode !== "nota-credito"

  const addLine = () => {
    setLines(current => {
      const isSale = mode === "venta-ci" || mode === "venta-factura"
      const line = isSale ? emptyLine(DEFAULT_CONTENT_ITEM) : lineForPosition(current.length)
      return [
        ...current,
        isSale
          ? { ...line, precio: suggestedSalePrice(line.codItem) }
          : line
      ]
    })
  }

  const applyAbonoPeriod = (period: string) => {
    const cleanPeriod = toDisplay(period)
    if (!cleanPeriod) {
      return
    }
    setLines(current => {
      const workingLines = current.length ? current : defaultMovementLines()
      const pairCount = Math.max(1, Math.ceil(workingLines.length / 2))
      const pairIndex = workingLines.length <= 2 ? 0 : abonoPairCursor % pairCount
      const firstIndex = pairIndex * 2

      return workingLines.map((line, index) =>
        index === firstIndex || index === firstIndex + 1
          ? { ...line, fechaPeriodoAbono: cleanPeriod }
          : line
      )
    })
    setAbonoPairCursor(current => {
      const pairCount = Math.max(1, Math.ceil(lines.length / 2))
      return lines.length <= 2 ? 0 : (current + 1) % pairCount
    })
  }

  useEffect(() => {
    setAbonoPairCursor(0)
    if (mode === "movimiento") {
      setLines(current => {
        if (current.length > 1) {
          return current
        }
        return defaultMovementLines()
      })
      return
    }
    if (mode === "venta-ci" || mode === "venta-factura") {
      setLines(current => {
        const contentLines = current.filter(line => CONTENT_ITEM_IDS.has(String(line.codItem)))
        return contentLines.length ? contentLines : [emptyLine(DEFAULT_CONTENT_ITEM)]
      })
    }
  }, [mode])

  useEffect(() => {
    if (mode !== "venta-ci" && mode !== "venta-factura") {
      return
    }
    setLines(current => current.map(line => ({
      ...line,
      precio: suggestedSalePrice(line.codItem)
    })))
  }, [mode, selectedLocation, suggestedSalePrice])

  return (
    <div className="content movimientos-layout">
      <StatusToasts statusMessage={statusMessage} errorMessage={errorMessage} />

      <main className="movimientos-main">
        <section className="movimientos-modebar">
          {MODES.map(option => (
            <button
              type="button"
              key={option.key}
              className={`movimientos-mode-button${mode === option.key ? " movimientos-mode-button--active" : ""}`}
              onClick={() => {
                setMode(option.key)
                setConfirmFiscalSave(false)
                setConfirmCreditNote(false)
                setLines(option.key === "movimiento" ? defaultMovementLines() : [emptyLine()])
                setEnvaseVacioCantidad("")
              }}
            >
              {option.label}
            </button>
          ))}
        </section>

        <section className="movimientos-selector">
            <div className="movimientos-search-panel">
              <label className="movimientos-field movimientos-field--wide">
                <span>Cliente / punto</span>
                <input
                  value={query}
                  onChange={event => {
                    const nextQuery = event.target.value
                    setQuery(nextQuery)
                    if (selectedLocation && nextQuery !== locationTitle(selectedLocation)) {
                      setSelectedLocation(null)
                    }
                  }}
                  onFocus={event => event.currentTarget.select()}
                  placeholder="Nombre, codigo o direccion"
                />
              </label>
              {selectedLocation ? (
                <div className="movimientos-selected-client">
                  <strong>{locationTitle(selectedLocation)}</strong>
                  <span>{locationAddress(selectedLocation) || "-"}</span>
                  <small>{locationIdentity(selectedLocation)}</small>
                </div>
              ) : (
                <div className="movimientos-selected-client movimientos-selected-client--empty">
                  <span>Sin cliente seleccionado.</span>
                </div>
              )}
            </div>
            <div className="movimientos-results">
              {locations.slice(0, CLIENT_SUGGESTION_LIMIT).map(location => (
                <button
                  type="button"
                  key={`${location.cod_cliente}-${location.nro_lugar_entrega}`}
                  className={`movimientos-result${
                    selectedLocation?.cod_cliente === location.cod_cliente &&
                    selectedLocation?.nro_lugar_entrega === location.nro_lugar_entrega
                      ? " movimientos-result--active"
                      : ""
                  }`}
                  onClick={() => {
                    setSelectedLocation(location)
                    setQuery(locationTitle(location))
                    setLocations([])
                  }}
                >
                  <strong>{locationTitle(location)}</strong>
                  <span>{locationAddress(location) || "-"}</span>
                  <small>{locationIdentity(location)}</small>
                </button>
              ))}
              {query.trim().length >= 2 && !locations.length ? (
                <span className="movimientos-empty-suggestions">Sin coincidencias.</span>
              ) : null}
            </div>
        </section>

        <section className="movimientos-workspace">
          <div className="movimientos-form">
            <div className="movimientos-form-scroll">
            {mode === "movimiento" ? (
              <>
                <FormRow>
                  <DateField label="Fecha remito" value={fecha} onChange={setFecha} />
                  <DateField label="Fecha referencia" value={fechaReferencia} onChange={setFechaReferencia} />
                  <SelectField label="Tipo" value={tipoMovimiento} onChange={value => setTipoMovimiento(value as "CI" | "RR")}>
                    <option value="CI">CI</option>
                    <option value="RR">RR</option>
                  </SelectField>
                  {tipoMovimiento === "RR" ? (
                    <TextField label="Prefijo RR" value={prefijoRr} onChange={setPrefijoRr} />
                  ) : null}
                  <NumberPartsField label="Numero" value={numero} onChange={setNumero} />
                </FormRow>
                <NumberSuggestion
                  value={suggestedNumber}
                  onPick={() => {
                    if (suggestedNumber) {
                      setNumero(String(suggestedNumber))
                    }
                  }}
                />
                <AbonosSelector abonos={abonos} onPick={applyAbonoPeriod} />
              </>
            ) : null}

            {mode === "cobro" ? (
              <>
                <FormRow>
                  <DateField label="Fecha recibo" value={fecha} onChange={setFecha} />
                  <MoneyField label="Importe cobrado" value={importeCobro} onChange={setImporteCobro} />
                  <SelectField
                    label="Comprobante de cobro"
                    value={cobroReceiptMode}
                    onChange={value => setCobroReceiptMode(value as "CI" | "venta")}
                  >
                    <option value="CI">CI manual</option>
                    <option value="venta">Factura del cliente</option>
                  </SelectField>
                </FormRow>
                {cobroReceiptMode === "CI" ? (
                  <>
                    <NumberPartsField label="Numero CI" value={numero} onChange={setNumero} />
                    <NumberSuggestion
                      value={suggestedNumber}
                      onPick={() => {
                        if (suggestedNumber) {
                          setNumero(String(suggestedNumber))
                        }
                      }}
                    />
                  </>
                ) : (
                  <label className="movimientos-field movimientos-field--wide">
                    <span>Factura como comprobante</span>
                    <select value={selectedCobroReceiptKey} onChange={event => setSelectedCobroReceiptKey(event.target.value)}>
                      <option value="">Seleccionar</option>
                      {pendingVentas.map(venta => (
                        <option key={cobroVentaKey(venta)} value={cobroVentaKey(venta)}>
                          {toDisplay(venta.comprobante) || movementLabel(venta.tipo_comprobante, venta.prefijo, venta.numero)} - Saldo {formatMoney(venta.saldo)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <section className="movimientos-cobro-ventas" aria-label="Facturas a cobrar">
                  <header className="movimientos-cobro-ventas-header">
                    <strong>Facturas a cobrar</strong>
                    <span>Seleccionado: {formatMoney(cobroSelectedTotal)}</span>
                  </header>
                  {pendingVentas.length ? (
                    pendingVentas.map(venta => {
                      const key = cobroVentaKey(venta)
                      const selected = selectedCobroVentaKeys.includes(key)
                      const application = cobroAplicaciones.find(row => cobroVentaKey(row.venta) === key)
                      return (
                        <label
                          key={key}
                          className={`movimientos-cobro-venta${selected ? " movimientos-cobro-venta--selected" : ""}`}
                        >
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => {
                              setSelectedCobroVentaKeys(current =>
                                current.includes(key)
                                  ? current.filter(currentKey => currentKey !== key)
                                  : [...current, key]
                              )
                            }}
                          />
                          <span className="movimientos-cobro-venta-label">
                            <strong>{toDisplay(venta.comprobante) || movementLabel(venta.tipo_comprobante, venta.prefijo, venta.numero)}</strong>
                            <small>Vto. {formatSpanishDate(toDisplay(venta.fecha_vencimiento || venta.fecha))}</small>
                          </span>
                          <span className="movimientos-cobro-venta-amount">
                            <small>Saldo {formatMoney(venta.saldo)}</small>
                            {selected ? <strong>Aplica {formatMoney(application?.aplicado || 0)}</strong> : null}
                          </span>
                        </label>
                      )
                    })
                  ) : (
                    <p className="movimientos-cobro-empty">No hay facturas pendientes para este cliente y punto.</p>
                  )}
                </section>
                <div className={`movimientos-cobro-summary${cobroSinAplicar > 0.05 ? " movimientos-cobro-summary--warning" : ""}`}>
                  <span>Importe a aplicar: <strong>{formatMoney(cobroImporte)}</strong></span>
                  {cobroImporte > 0 && cobroSinAplicar > 0.05 ? (
                    <strong>Faltan facturas por seleccionar: {formatMoney(cobroSinAplicar)}</strong>
                  ) : selectedCobroVentas.length ? (
                    <span>Se aplica desde la más antigua; el parcial queda en la más reciente.</span>
                  ) : (
                    <span>Seleccione las facturas que paga este cobro.</span>
                  )}
                </div>
              </>
            ) : null}

            {mode === "venta-ci" ? (
              <>
                <FormRow>
                  <DateField label="Fecha" value={fecha} onChange={setFecha} />
                  <NumberPartsField label="Numero CI" value={numeroCi} onChange={setNumeroCi} />
                </FormRow>
                <NumberSuggestion
                  value={suggestedNumber}
                  onPick={() => {
                    if (suggestedNumber) {
                      setNumeroCi(String(suggestedNumber))
                    }
                  }}
                />
                <EnvasesVaciosFields
                  item={envaseVacioItem}
                  cantidad={envaseVacioCantidad}
                  onItem={setEnvaseVacioItem}
                  onCantidad={setEnvaseVacioCantidad}
                />
              </>
            ) : null}

            {mode === "venta-factura" ? (
              <>
                <FormRow>
                  <DateField label="Fecha factura" value={fecha} onChange={setFecha} />
                  <DateField label="Fecha movimiento" value={fechaMovimiento} onChange={setFechaMovimiento} />
                  <SelectField label="Factura" value={tipoFactura} onChange={value => setTipoFactura(value as "FA" | "FB")}>
                    <option value="FA">FA/8</option>
                    <option value="FB">FB/8</option>
                  </SelectField>
                  <NumberPartsField label="Numero CI" value={numeroCi} onChange={setNumeroCi} />
                </FormRow>
                <NumberSuggestion
                  value={suggestedNumber}
                  onPick={() => {
                    if (suggestedNumber) {
                      setNumeroCi(String(suggestedNumber))
                    }
                  }}
                />
                <EnvasesVaciosFields
                  item={envaseVacioItem}
                  cantidad={envaseVacioCantidad}
                  onItem={setEnvaseVacioItem}
                  onCantidad={setEnvaseVacioCantidad}
                />
              </>
            ) : null}

            {mode === "eliminar" ? (
              <>
                <FormRow>
                  <SelectField label="Tipo" value={tipoMovimiento} onChange={value => setTipoMovimiento(value as "CI" | "RR")}>
                    <option value="CI">CI</option>
                    <option value="RR">RR</option>
                  </SelectField>
                  {tipoMovimiento === "RR" ? (
                    <TextField label="Prefijo RR" value={prefijoRr} onChange={setPrefijoRr} />
                  ) : null}
                  <NumberPartsField label="Numero" value={numero} onChange={setNumero} />
                </FormRow>
                <fieldset className="movimientos-delete-options" disabled={isLoading}>
                  <label>
                    <input type="checkbox" checked={deleteAll} onChange={event => setDeleteAll(event.target.checked)} />
                    Eliminar todo
                  </label>
                  {!deleteAll ? <div className="movimientos-delete-options-list">
                    {([['ventas', 'Ventas'], ['movimientos', 'Movimientos'], ['cobros', 'Cobros']] as const).map(([key, label]) => (
                      <label key={key}>
                        <input type="checkbox" checked={deleteTypes.includes(key)} onChange={event => {
                          const checked = event.target.checked
                          setDeleteTypes(current => checked ? [...current, key] : current.filter(value => value !== key))
                        }} />
                        {label}
                      </label>
                    ))}
                  </div> : null}
                </fieldset>
                {!deleteCategories.length ? <p role="status">Seleccione al menos una opcion.</p> : null}
                {deleteCategories.length ? <DeleteMovementPreview value={deletePreview} loading={deletePreviewLoading} /> : null}
              </>
            ) : null}

            {mode === "nota-credito" ? (
              <>
                <FormRow>
                  <DateField label="Fecha NC" value={fecha} onChange={setFecha} />
                  <label className="movimientos-field movimientos-field--wide">
                    <span>Factura original</span>
                    <select
                      value={selectedCreditInvoiceKey}
                      disabled={!selectedLocation}
                      onChange={event => {
                        const key = event.target.value
                        setSelectedCreditInvoiceKey(key)
                        const invoice = creditInvoices.find(item =>
                          `${item.tipo_comprobante}/${item.prefijo}/${item.numero}` === key
                        )
                        if (!invoice) {
                          setNumeroNotaCredito("")
                          return
                        }
                        setTipoNotaCredito(toDisplay(invoice.tipo_comprobante) as "FA" | "FB")
                        setPrefijoNotaCredito(toDisplay(invoice.prefijo))
                        setNumeroNotaCredito(toDisplay(invoice.numero))
                      }}
                    >
                      <option value="">
                        {selectedLocation ? "Seleccionar factura autorizada" : "Seleccione primero cliente y punto"}
                      </option>
                      {creditInvoices.map(invoice => (
                        <option
                          key={`${invoice.tipo_comprobante}/${invoice.prefijo}/${invoice.numero}`}
                          value={`${invoice.tipo_comprobante}/${invoice.prefijo}/${invoice.numero}`}
                        >
                          {toDisplay(invoice.tipo_comprobante)}/{toDisplay(invoice.prefijo)}-{toDisplay(invoice.numero)} | {formatSpanishDate(toDisplay(invoice.fecha_operacion))} | {formatMoney(invoice.total)}
                        </option>
                      ))}
                    </select>
                  </label>
                </FormRow>
                <label className="movimientos-check">
                  <input
                    type="checkbox"
                    checked={confirmCreditNote}
                    onChange={event => setConfirmCreditNote(event.target.checked)}
                  />
                  <span>Autorizar NC y transformar factura</span>
                </label>
              </>
            ) : null}

            {showItemLines ? (
              <LineEditor
                lines={lines}
                itemsCatalog={mode === "venta-ci" || mode === "venta-factura" ? saleItems : availableItems}
                showPrice={mode !== "movimiento"}
                showPeriod={mode === "movimiento"}
                onChange={updateLine}
                onAdd={addLine}
                onRemove={index => setLines(current => current.filter((_, lineIndex) => lineIndex !== index))}
              />
            ) : null}

            {mode === "venta-factura" ? (
              <label className="movimientos-check">
                <input
                  type="checkbox"
                  checked={confirmFiscalSave}
                  onChange={event => setConfirmFiscalSave(event.target.checked)}
                />
                <span>Autorizar con CAE y guardar</span>
              </label>
            ) : null}

            <div className="movimientos-actions">
              <button
                type="button"
                className="fetch-button fetch-button--success"
                onClick={runSave}
                disabled={
                  !canOperate ||
                  (mode === "eliminar" && !deletePreviewReady) ||
                  (mode === "venta-factura" && !confirmFiscalSave) ||
                  (mode === "nota-credito" && (!confirmCreditNote || !selectedCreditInvoice)) ||
                  (mode === "cobro" && (
                    !selectedCobroVentas.length ||
                    !Number.isFinite(cobroImporte) ||
                    cobroImporte <= 0 ||
                    cobroSinAplicar > 0.05 ||
                    (cobroReceiptMode === "CI" ? !/^\d+$/.test(numero) : !selectedCobroReceiptVenta)
                  ))
                }
              >
                {mode === "venta-factura"
                  ? "Autorizar y guardar"
                  : mode === "nota-credito"
                    ? "Autorizar NC"
                    : mode === "eliminar"
                      ? "Eliminar"
                      : "Guardar"}
              </button>
            </div>
            </div>
            <VentaDetail value={ventaDetail} onClose={closeVentaDetail} />
          </div>

          <AccountPanel
            account={account}
            savedRowKeys={savedRowKeys}
            previewRowKeys={previewRowKeys}
            activeCiNumber={activeCiNumber}
            selectedAbonoPeriods={selectedAbonoPeriods}
            onSelectVenta={openVentaDetail}
          />
        </section>
      </main>
    </div>
  )
}

function FormRow({ children }: { children: React.ReactNode }) {
  return <div className="movimientos-form-row">{children}</div>
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  selectOnFocus = false
}: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  selectOnFocus?: boolean
}) {
  return (
    <label className="movimientos-field">
      <span>{label}</span>
      <input
        value={value}
        onChange={event => onChange(event.target.value)}
        onFocus={event => {
          if (selectOnFocus) {
            event.currentTarget.select()
          }
        }}
        placeholder={placeholder}
      />
    </label>
  )
}

function MoneyField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="movimientos-field">
      <span>{label}</span>
      <input
        className="movimientos-money-input"
        inputMode="decimal"
        value={value}
        onChange={event => onChange(normalizePrice(event.target.value))}
      />
    </label>
  )
}

function NumberPartsField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const splitNumber = (numberValue: string) => {
    const digits = String(numberValue || "").replace(/\D/g, "")
    if (!digits) {
      return { first: "", second: "" }
    }
    if (digits.length <= 3) {
      return { first: digits, second: "" }
    }
    return { first: digits.slice(0, -3), second: digits.slice(-3) }
  }
  const [parts, setParts] = useState(() => splitNumber(value))
  const lastEmittedValue = useRef<string | null>(null)

  useEffect(() => {
    const normalized = String(value || "").replace(/\D/g, "")
    const numericValue = normalized ? String(Number(normalized)) : ""
    if (lastEmittedValue.current !== numericValue) {
      setParts(splitNumber(value))
      lastEmittedValue.current = numericValue
    }
  }, [value])

  const setPart = (part: "first" | "second", next: string) => {
    const clean = next.replace(/\D/g, "").slice(0, 3)
    const updated = { ...parts, [part]: clean }
    const joined = `${updated.first}${updated.second}`
    const numericValue = joined ? String(Number(joined)) : ""
    lastEmittedValue.current = numericValue
    onChange(numericValue)
    setParts(updated)
  }

  return (
    <label className="movimientos-field movimientos-number-field">
      <span>{label}</span>
      <div className="movimientos-number-parts">
        <input
          aria-label={`${label} primera parte`}
          inputMode="numeric"
          maxLength={3}
          value={parts.first}
          onChange={event => setPart("first", event.target.value)}
          onFocus={event => event.currentTarget.select()}
        />
        <span aria-hidden="true"> </span>
        <input
          aria-label={`${label} segunda parte`}
          inputMode="numeric"
          maxLength={3}
          value={parts.second}
          onChange={event => setPart("second", event.target.value)}
          onFocus={event => event.currentTarget.select()}
        />
      </div>
    </label>
  )
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="movimientos-field">
      <span>{label}</span>
      <SpanishDateInput value={value} onChange={onChange} ariaLabel={label} />
    </label>
  )
}

function SelectField({
  label,
  value,
  onChange,
  children
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
}) {
  return (
    <label className="movimientos-field">
      <span>{label}</span>
      <select value={value} onChange={event => onChange(event.target.value)}>
        {children}
      </select>
    </label>
  )
}

function NumberSuggestion({ value, onPick }: { value: number | null; onPick: () => void }) {
  if (!value) {
    return null
  }
  return (
    <button type="button" className="movimientos-suggestion-button" onClick={onPick}>
      Sugerido: {value}
    </button>
  )
}

function EnvasesVaciosFields({
  item,
  cantidad,
  onItem,
  onCantidad
}: {
  item: string
  cantidad: string
  onItem: (value: string) => void
  onCantidad: (value: string) => void
}) {
  return (
    <div className="movimientos-envases">
      <SelectField label="Envase vacio" value={item} onChange={onItem}>
        <option value="5">5 E20</option>
        <option value="6">6 E10</option>
      </SelectField>
      <TextField label="Cantidad" value={cantidad} onChange={onCantidad} selectOnFocus />
    </div>
  )
}

function AbonosSelector({
  abonos,
  onPick
}: {
  abonos: Array<Record<string, unknown>>
  onPick: (period: string) => void
}) {
  return (
    <div className="movimientos-abonos" aria-label="Sugerencias de periodo de abono">
      {GLOBAL_ABONO_PERIOD_SUGGESTIONS.map(suggestion => (
        <button key={suggestion.period} type="button" onClick={() => onPick(suggestion.period)}>
          <strong>{formatSpanishDate(suggestion.period)}</strong>
          <span>{suggestion.title}</span>
        </button>
      ))}
      {abonos.map(abono => {
        const period = toDisplay(abono.fecha_periodo_abono)
        const key = `${toDisplay(abono.tipo_comprobante)}/${toDisplay(abono.prefijo)}-${toDisplay(abono.numero)}`
        if (!period) {
          return null
        }
        return (
          <button key={key} type="button" onClick={() => onPick(period)}>
            <strong>{formatSpanishDate(period)}</strong>
          </button>
        )
      })}
    </div>
  )
}

function LineEditor({
  lines,
  itemsCatalog,
  showPrice,
  showPeriod,
  onChange,
  onAdd,
  onRemove
}: {
  lines: Line[]
  itemsCatalog: MovimientosItem[]
  showPrice: boolean
  showPeriod: boolean
  onChange: (index: number, field: keyof Line, value: string) => void
  onAdd: () => void
  onRemove: (index: number) => void
}) {
  return (
    <div className="movimientos-lines">
      <div className="movimientos-lines-header">
        <strong>Items</strong>
        <button type="button" onClick={onAdd}>Agregar</button>
      </div>
      {lines.map((line, index) => (
        <div className={`movimientos-line${showPrice || showPeriod ? "" : " movimientos-line--compact"}`} key={`${index}-${line.codItem}`}>
          <label className="movimientos-field">
            <span>Item</span>
            <select value={line.codItem} onChange={event => onChange(index, "codItem", event.target.value)}>
              {itemsCatalog.map(item => (
                <option key={item.cod_item} value={item.cod_item}>
                  {itemLabel(item)}
                </option>
              ))}
            </select>
          </label>
          <TextField label="Cantidad" value={line.cantidad} onChange={value => onChange(index, "cantidad", value)} selectOnFocus />
          {showPrice ? (
            <MoneyField label="Precio" value={line.precio} onChange={value => onChange(index, "precio", value)} />
          ) : null}
          {showPeriod ? (
            <DateField
              label="Periodo"
              value={line.fechaPeriodoAbono}
              onChange={value => onChange(index, "fechaPeriodoAbono", value)}
            />
          ) : null}
          <button
            type="button"
            className="movimientos-icon-button"
            aria-label="Quitar item"
            title="Quitar item"
            onClick={() => onRemove(index)}
            disabled={lines.length === 1}
          >
            x
          </button>
        </div>
      ))}
    </div>
  )
}

function DeleteMovementPreview({ value, loading = false }: { value: Record<string, unknown> | null; loading?: boolean }) {
  if (!value) {
    return (
      <section className="movimientos-delete-preview movimientos-delete-preview--empty" aria-busy={loading} role="status">
        {loading ? "Buscando comprobante..." : "Ingrese el comprobante para verificar qué se eliminará."}
      </section>
    )
  }

  const error = toDisplay(value.error)
  if (error) {
    return <section className="movimientos-delete-preview movimientos-delete-preview--error">{error}</section>
  }

  const movement = (value.movement as Record<string, unknown> | undefined) || {}
  const items = Array.isArray(value.items) ? value.items as Array<Record<string, unknown>> : []
  const blocked = Boolean(value.blocked)
  const blockReason = toDisplay(value.blockReason)
  const dependencies = (value.dependencies as Record<string, unknown>) || {}
  const ventas = (value.linkedVentas as Array<Record<string, unknown>>) || []
  const applications = (value.applications as Array<Record<string, unknown>>) || []

  return (
    <section className={`movimientos-delete-preview${blocked ? " movimientos-delete-preview--blocked" : ""}`}>
      <div className="movimientos-delete-preview-header">
        <div>
          <strong>{blocked ? "Eliminacion bloqueada" : "Registros a eliminar"}</strong>
          <span>{movementLabel(movement.tipo_comprobante, movement.prefijo_remito, movement.numero_remito)}</span>
        </div>
        <small>{formatSpanishDate(toDisplay(movement.fecha))}</small>
      </div>
      <span className="movimientos-delete-preview-client">
        {toDisplay(movement.razon_social) || "Cliente sin razon social"} · Cliente {toDisplay(movement.cod_cliente)} / Punto {toDisplay(movement.nro_lugar_entrega)}
      </span>
      {blockReason ? <p>{blockReason}</p> : null}
      <p>{Number(dependencies.movfisicos || 0)} movimientos · {Number(dependencies.ventas || 0)} ventas · {Number(dependencies.cobros || 0)} cobros · {Number(dependencies.cobros_aplicados || 0)} aplicaciones</p>
      {Number(dependencies.retenciones || 0) > 0 ? <p>Retenciones asociadas: {Number(dependencies.retenciones)}</p> : null}
      {ventas.map(venta => <p key={ventaIdentity(venta)}>Venta: {movementLabel(venta.tipo_comprobante, venta.prefijo, venta.numero)}</p>)}
      {applications.length ? <table>
        <thead><tr><th>Cobro</th><th>Aplicado a</th><th>Importe</th></tr></thead>
        <tbody>{applications.map((row, index) => <tr key={index}>
          <td>{movementLabel(row.tipo_comprobante_cobro, row.prefijo_recibo, row.numero_recibo)}</td>
          <td>{movementLabel(row.tipo_comprobante, row.prefijo, row.numero)}</td>
          <td>{formatMoney(row.importe_aplicado)}</td>
        </tr>)}</tbody>
      </table> : null}
      {items.length ? <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Cant.</th>
            <th>Periodo</th>
          </tr>
        </thead>
        <tbody>
          {items.map(item => (
            <tr key={toDisplay(item.nro_orden)}>
              <td>{toDisplay(item.item) || toDisplay(item.cod_item)}</td>
              <td>{toDisplay(item.cantidad)}</td>
              <td>{formatSpanishDate(toDisplay(item.fecha_periodo_abono)) || "-"}</td>
            </tr>
          ))}
        </tbody>
      </table> : null}
    </section>
  )
}

function AccountPanel({
  account,
  savedRowKeys,
  previewRowKeys,
  activeCiNumber,
  selectedAbonoPeriods,
  onSelectVenta
}: {
  account: MovimientosAccountState | null
  savedRowKeys: string[]
  previewRowKeys: string[]
  activeCiNumber: number | null
  selectedAbonoPeriods: string[]
  onSelectVenta: (venta: Record<string, unknown>) => void
}) {
  const movimientosContenido = (account?.movimientos ?? []).filter(row =>
    CONTENT_ITEM_IDS.has(String(row.cod_item))
  )
  const periodByVenta = new Map<string, number>()

  for (const venta of account?.ventas ?? []) {
    if (!isAbonoVenta(venta)) {
      continue
    }
    const periodIndex = selectedAbonoPeriods.indexOf(toDisplay(venta.fecha))
    if (periodIndex >= 0) {
      periodByVenta.set(ventaIdentity(venta), periodIndex)
    }
  }

  const getPeriodIndex = (tone: AccountTone, row: Record<string, unknown>) => {
    if (tone === "movimientos") {
      return selectedAbonoPeriods.indexOf(toDisplay(row.fecha_periodo_abono))
    }
    if (tone === "ventas") {
      return periodByVenta.get(ventaIdentity(row)) ?? -1
    }
    const appliedIdentity = `${toDisplay(row.aplicado_tipo)}/${toDisplay(row.aplicado_prefijo)}/${toDisplay(row.aplicado_numero)}`
    return periodByVenta.get(appliedIdentity) ?? -1
  }

  return (
    <section className="movimientos-account">
      <h3>Estado de cuenta</h3>
      <div className="movimientos-history-grid">
        <MiniTable
          title="Ventas"
          tone="ventas"
          rows={account?.ventas ?? []}
          savedRowKeys={savedRowKeys}
          previewRowKeys={previewRowKeys}
          activeCiNumber={activeCiNumber}
          getPeriodIndex={getPeriodIndex}
          onRowClick={onSelectVenta}
          columns={[
            ["fecha", "Vto."],
            ["comprobante", "Comp."],
            ["importe", "Importe"],
            ["pagado", "Pagado"],
            ["saldo", "Saldo"],
            ["estado", "E"]
          ]}
        />
        <MiniTable
          title="Movimientos fisicos"
          tone="movimientos"
          rows={movimientosContenido}
          savedRowKeys={savedRowKeys}
          previewRowKeys={previewRowKeys}
          activeCiNumber={activeCiNumber}
          getPeriodIndex={getPeriodIndex}
          columns={[
            ["fecha", "Fecha"],
            ["comprobante", "Comp."],
            ["item", "Item"],
            ["cantidad", "Cant."],
            ["fecha_periodo_abono", "Periodo"]
          ]}
        />
        <MiniTable
          title="Cobros"
          tone="cobros"
          rows={account?.cobros ?? []}
          savedRowKeys={savedRowKeys}
          previewRowKeys={previewRowKeys}
          activeCiNumber={activeCiNumber}
          getPeriodIndex={getPeriodIndex}
          columns={[
            ["fecha", "Fecha"],
            ["recibo", "Recibo"],
            ["aplicado_a", "Aplicado"],
            ["importe", "Importe"]
          ]}
        />
      </div>
    </section>
  )
}

function VentaDetail({
  value,
  onClose
}: {
  value: { venta: Record<string, unknown>; items: Array<Record<string, unknown>> } | null
  onClose: () => void
}) {
  if (!value) {
    return null
  }

  return (
    <section className="movimientos-venta-detail" aria-label="Detalle de venta">
      <div className="movimientos-venta-detail-header">
        <div>
          <h4>Detalle {toDisplay(value.venta.comprobante)}</h4>
          <span>{formatSpanishDate(toDisplay(value.venta.fecha))}</span>
        </div>
        <button type="button" aria-label="Cerrar detalle" title="Cerrar detalle" onClick={onClose}>x</button>
      </div>
      <table>
        <thead>
          <tr>
            <th>Producto</th>
            <th>Cant.</th>
            <th>Precio</th>
          </tr>
        </thead>
        <tbody>
          {value.items.map(item => (
            <tr key={toDisplay(item.orden)}>
              <td>{toDisplay(item.denominacion) || "-"}</td>
              <td>{toDisplay(item.cantidad) || "-"}</td>
              <td>{formatMoney(item.precio)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function MiniTable({
  title,
  tone,
  rows,
  columns,
  savedRowKeys,
  previewRowKeys,
  activeCiNumber,
  getPeriodIndex,
  onRowClick
}: {
  title: string
  tone: AccountTone
  rows: Array<Record<string, unknown>>
  columns: Array<[string, string]>
  savedRowKeys: string[]
  previewRowKeys: string[]
  activeCiNumber: number | null
  getPeriodIndex: (tone: AccountTone, row: Record<string, unknown>) => number
  onRowClick?: (row: Record<string, unknown>) => void
}) {
  const formatCell = (row: Record<string, unknown>, key: string) => {
    if (key === "estado") {
      const estado = String(row.estado || "").toLowerCase()
      if (estado === "pagada") return "P"
      if (estado === "anulada") return "N"
      return ""
    }
    if (key === "importe" || key === "pagado" || key === "saldo") {
      return formatMoney(row[key])
    }
    if (key === "fecha" || key === "fecha_periodo_abono") {
      return formatSpanishDate(toDisplay(row[key])) || "-"
    }
    return toDisplay(row[key]) || "-"
  }

  return (
    <div className={`movimientos-mini-table movimientos-mini-table--${tone}`}>
      <h4>{title}</h4>
      <table>
        <thead>
          <tr>
            {columns.map(([, label]) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.slice(0, 30).map((row, index) => (
              <tr
                key={`${accountRowKey(tone, row)}-${index}`}
                className={[
                  savedRowKeys.includes(accountRowKey(tone, row)) ? "movimientos-row--saved" : "",
                  (previewRowKeys.includes(accountRowKey(tone, row)) || (tone === "cobros" && previewRowKeys.includes(applicationRowKey(row)))) ? "movimientos-row--preview" : "",
                  onRowClick ? "movimientos-row--clickable" : "",
                  accountRowMatchesCi(tone, row, activeCiNumber) ? "movimientos-row--ci-match" : "",
                  tone === "ventas" && ["NA", "NB", "NC"].includes(toDisplay(row.tipo_comprobante).toUpperCase()) ? "movimientos-row--credit-note" : "",
                  getPeriodIndex(tone, row) >= 0 ? `movimientos-row--period-${getPeriodIndex(tone, row)}` : ""
                ].filter(Boolean).join(" ")}
                onClick={() => onRowClick?.(row)}
              >
                {columns.map(([key]) => (
                  <td key={key}>{formatCell(row, key)}</td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={columns.length}>Sin datos recientes.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
