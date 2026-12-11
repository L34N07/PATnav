const { LocalSqlServer, PythonOdbcSqlServer } = require('./local-sql-server')
const { AbonoRepository } = require('./abono-repository')
const { ArcaApiProvider } = require('./arca-api-provider')
const { AbonoAuthorizationService } = require('./abono-authorization-service')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')
const { AbonoEmailOutbox } = require('./abono-email-outbox')

const ABONOS_PRODUCTION_CONFIRMATION = 'CONFIRMAR_ABONOS_PRODUCCION'

function buildRuntime(payload) {
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()
  assertRuntimeDatabase({ runtime, sqlSummary: sql.getConnectionSummary() })
  const service = new AbonoAuthorizationService({
    repository: new AbonoRepository(sql),
    provider: new ArcaApiProvider({
      environment: runtime.environment,
      representada: payload?.representada || process.env.ARCA_REPRESENTADA_CUIT || '20220334857',
      ptoVta: runtime.ptoVtaElectronico,
      concepto: 2,
      fechaHomologacion: payload?.fechaEmision,
      legacyPriceMode: 'gross'
    })
  })
  return { runtime, sql, service }
}

function previewAbonos(payload, suppliedRequest) {
    const { runtime, sql, service } = buildRuntime(payload)
    const request = suppliedRequest
    const preflight = service.buildPendingFiscalPreflight().buildPreview({
      targetDate: request.fechaHomologacion || request.desde
    })

    if (request.allowExtensions) {
      const batch = service.buildBatchPreview(request)
      const candidatos = [
        ...batch.previews.map(preview => {
          const action = preview.billingAction
          const existing = preview.existingAbonoToUpdate
          const motivo = action === 'actualizar_f4'
            ? `Se actualizara FC/4-${existing.numero} con los dispensers activos.`
            : action === 'ampliar_f7'
              ? `Se creara un abono F/7 adicional solo por ${preview.abono.items.reduce((sum, item) => sum + Number(item.cantidad || 0), 0)} dispenser(es) nuevo(s).`
              : null
          return {
            cliente: preview.selectedCandidate.cod_cliente,
            punto: preview.selectedCandidate.nro_lugar_entrega,
            razon_social: preview.selectedCandidate.razon_social,
            tipo: preview.abono.tipoComprobante,
            prefijo: preview.abono.fiscalClassification.prefijo,
            destino: preview.abono.fiscalClassification.destination,
            total: preview.totals.legacyGrossTotal,
            dispensers: preview.abono.items.reduce((sum, item) => sum + Number(item.cantidad || 0), 0),
            items: preview.abono.items.length,
            periodo: preview.abono.periodoServicio.yyyymm,
            fecha_vencimiento: preview.abono.fechaVencimiento,
            estado: 'listo',
            motivo,
            warnings: motivo ? [motivo] : []
          }
        }),
        ...batch.discarded.map(discard => ({
          cliente: discard.cod_cliente,
          punto: discard.nro_lugar_entrega,
          razon_social: discard.razon_social,
          tipo: 'REVISAR',
          prefijo: 0,
          destino: 'revisar',
          total: 0,
          dispensers: discard.valid_dispenser_count || 0,
          items: 0,
          periodo: request.desde.slice(0, 7).replace('-', ''),
          estado: 'descartado',
          motivo: (discard.reasons || []).join('; ') || 'No se pudo preparar el abono.',
          warnings: discard.reasons || []
        }))
      ]

      return {
        modo: 'PREVIEW',
        environment: runtime.environment,
        escribe_db: false,
        llama_arca: false,
        confirmacion_requerida_para_generar:
          runtime.environment === 'produccion' ? ABONOS_PRODUCTION_CONFIRMATION : 'CONFIRMAR_ABONOS_HOMOLOGACION',
        db: sql.getConnectionSummary(),
        preflight,
        resumen: service.buildPreviewSummary(batch),
        candidatos,
        descartes: batch.discarded
      }
    }

    const rangePreview = service.repository.getRangePreview({
      desde: request.desde,
      hasta: request.hasta,
      limit: request.limit,
      periodoDate: request.desde
    })
    const evaluatedCandidates = rangePreview.candidatos || []

    return {
      modo: 'PREVIEW',
      environment: runtime.environment,
      escribe_db: false,
      llama_arca: false,
      confirmacion_requerida_para_generar:
        runtime.environment === 'produccion' ? ABONOS_PRODUCTION_CONFIRMATION : 'CONFIRMAR_ABONOS_HOMOLOGACION',
      db: sql.getConnectionSummary(),
      preflight,
      resumen: service.buildPreviewSummaryFromRange(rangePreview.resumen || {}),
      candidatos: evaluatedCandidates.map(candidate => ({
        cliente: candidate.cod_cliente,
        punto: candidate.nro_lugar_entrega,
        razon_social: candidate.razon_social,
        tipo: candidate.tipo_comprobante,
        prefijo: candidate.prefijo_destino,
        destino: candidate.destino_facturacion,
        total: candidate.total_bruto,
        dispensers: candidate.dispensers,
        items: candidate.items,
        periodo: candidate.periodo,
        fecha_vencimiento: candidate.fecha_vencimiento,
        estado: candidate.estado_preview,
        motivo: candidate.motivo_preview,
        warnings: candidate.motivo_preview ? [candidate.motivo_preview] : []
      })),
      descartes: []
    }
}

async function generateAbonos(payload, request) {
  if (payload?.environment !== 'produccion' || payload?.confirmation !== ABONOS_PRODUCTION_CONFIRMATION) {
    throw new Error('Confirmacion de generacion en produccion invalida.')
  }
  const { runtime, service } = buildRuntime(payload)
  const result = await service.processBatch({ ...request, emailOutbox: new AbonoEmailOutbox() })
  return {
    modo: 'CONFIRMADO_PRODUCCION',
    environment: runtime.environment,
    resumen: result.summary,
    resultados: result.results,
    emails_pendientes: result.results.filter(row => row.email_queued).length
  }
}

module.exports = { previewAbonos, generateAbonos, buildRuntime }
