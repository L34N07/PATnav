const { contextBridge, ipcRenderer } = require('electron')

const electronAPI = Object.freeze({
  getClientes: () => ipcRenderer.invoke('python:get_clientes'),
  clientOnboardingInitialData: () => ipcRenderer.invoke('clientes:onboarding_initial_data'),
  createOnboardingClient: payload => ipcRenderer.invoke('clientes:onboarding_create', payload),
  clientOnboardingDeliveryContext: payload => ipcRenderer.invoke('clientes:onboarding_delivery_context', payload),
  clientOnboardingBillingClientContext: payload => ipcRenderer.invoke('clientes:onboarding_billing_client_context', payload),
  clientOnboardingSearchStreets: payload => ipcRenderer.invoke('clientes:onboarding_search_streets', payload),
  createOnboardingDelivery: payload => ipcRenderer.invoke('clientes:onboarding_create_delivery', payload),
  clientOnboardingSearchRouteReferences: payload => ipcRenderer.invoke('clientes:onboarding_search_route_references', payload),
  clientOnboardingReferenceRoutes: payload => ipcRenderer.invoke('clientes:onboarding_reference_routes', payload),
  clientOnboardingPreviewRoute: payload => ipcRenderer.invoke('clientes:onboarding_preview_route', payload),
  createOnboardingRoute: payload => ipcRenderer.invoke('clientes:onboarding_create_route', payload),
  clientOnboardingManageContext: payload => ipcRenderer.invoke('clientes:onboarding_manage_context', payload),
  updateOnboardingClient: payload => ipcRenderer.invoke('clientes:onboarding_update_client', payload),
  updateOnboardingDelivery: payload => ipcRenderer.invoke('clientes:onboarding_update_delivery', payload),
  updateOnboardingDispenser: payload => ipcRenderer.invoke('clientes:onboarding_update_dispenser', payload),
  updateOnboardingRoute: payload => ipcRenderer.invoke('clientes:onboarding_update_route', payload),
  previewOnboardingBaja: payload => ipcRenderer.invoke('clientes:onboarding_preview_baja', payload),
  executeOnboardingBaja: payload => ipcRenderer.invoke('clientes:onboarding_execute_baja', payload),
  getAppUser: username => ipcRenderer.invoke('python:get_app_user', { username }),
  getAppUsers: userType => ipcRenderer.invoke('python:get_app_users', { userType }),
  traerIncongruencias: () => ipcRenderer.invoke('python:traer_incongruencias'),
  updateCliente: payload => ipcRenderer.invoke('python:update_cliente', payload),
  modificarCobrosImpagos: () => ipcRenderer.invoke('python:modificar_cobros_impagos'),
  resumen_remitos: () => ipcRenderer.invoke('python:resumen_remitos'),
  traer_resumen_prestamos: () => ipcRenderer.invoke('python:traer_resumen_prestamos'),
  traer_facturas_atrasadas: () => ipcRenderer.invoke('python:traer_facturas_atrasadas'),
  traer_ignorar: () => ipcRenderer.invoke('python:traer_ignorar'),
  traer_movimientos_cliente: (codCliente, subcodigo = "") =>
    ipcRenderer.invoke('python:traer_movimientos_cliente', { codCliente, subcodigo }),
  actualizar_infoextra_por_registro: payload =>
    ipcRenderer.invoke('python:actualizar_infoextra_por_registro', payload),
  actualizar_nuevo_stock: payload =>
    ipcRenderer.invoke('python:actualizar_nuevo_stock', payload),
  updateUserPermissions: payload => ipcRenderer.invoke('python:update_user_permissions', payload),
  insertarEnvasesEnHojaDeRuta: () => ipcRenderer.invoke('python:insertar_envases_en_hoja_de_ruta'),
  insertarMensajesLotePorLote: payload =>
    ipcRenderer.invoke('python:insertar_mensajes_lote_por_lote', payload),
  ingresarRegistroHojaDeRuta: payload =>
    ipcRenderer.invoke('python:ingresar_registro_hoja_de_ruta', payload),
  editarRegistroHojaDeRuta: payload => ipcRenderer.invoke('python:editar_registro_hdr', payload),
  traer_hoja_de_ruta: () => ipcRenderer.invoke('python:traer_hoja_de_ruta'),
  previewHojaDeRutaPdf: payload => ipcRenderer.invoke('pdf:preview_hoja_de_ruta', payload),
  listFacultadFacturas: payload => ipcRenderer.invoke('facultad:list_facturas', payload),
  listFacultadLedgerFacturas: () => ipcRenderer.invoke('facultad:list_ledger_facturas'),
  previewFacultadFacturasPdf: payload =>
    ipcRenderer.invoke('pdf:preview_facultad_facturas', payload),
  previewFacultadLedgerFacturasPdf: () =>
    ipcRenderer.invoke('pdf:preview_facultad_ledger_facturas'),
  printHojaDeRutaPdf: payload => ipcRenderer.invoke('pdf:print_hoja_de_ruta', payload),
  selectDirectory: () => ipcRenderer.invoke('dialog:select_directory'),
  saveFacultadFacturasPdfs: payload =>
    ipcRenderer.invoke('pdf:save_facultad_facturas_to_directory', payload),
  savePdfToDirectory: payload => ipcRenderer.invoke('pdf:save_pdf_to_directory', payload),
  savePdf: payload => ipcRenderer.invoke('pdf:save_pdf', payload),
  openPdf: payload => ipcRenderer.invoke('pdf:open_pdf', payload),
  listUploadImages: () => ipcRenderer.invoke('uploads:list_images'),
  deleteProcessedUploadImages: () => ipcRenderer.invoke('uploads:delete_processed_images'),
  analyzeUploadImage: filePath => ipcRenderer.invoke('python:analyze_upload_image', { filePath }),
  processUploadImage: (filePath, allowDuplicate = false, analysis = undefined) =>
    ipcRenderer.invoke('python:process_upload_image', { filePath, allowDuplicate, analysis }),
  markUploadProcessed: filePath =>
    ipcRenderer.invoke('python:mark_upload_processed', { filePath }),
  listTransferTable: tableName =>
    ipcRenderer.invoke('python:list_transfer_table', { tableName }),
  deleteTransferTableRow: (tableName, rowId) =>
    ipcRenderer.invoke('python:delete_transfer_table_row', { tableName, rowId }),
  addUsuarioTransferencia: payload =>
    ipcRenderer.invoke('python:add_usuario_transferencia', payload),
  listUnidentifiedTransferencias: () =>
    ipcRenderer.invoke('python:list_unidentified_transferencias'),
  listIdentifiedTransferencias: () =>
    ipcRenderer.invoke('python:list_identified_transferencias'),
  listTransferAddressCandidates: () =>
    ipcRenderer.invoke('python:list_transfer_address_candidates'),
  listTransferVentas: payload =>
    ipcRenderer.invoke('python:list_transfer_ventas', payload),
  findCobroVenta: payload => ipcRenderer.invoke('python:find_cobro_venta', payload),
  searchCobroVentas: payload => ipcRenderer.invoke('python:search_cobro_ventas', payload),
  checkCobroComprobante: payload =>
    ipcRenderer.invoke('python:check_cobro_comprobante', payload),
  applyTransferPayment: payload =>
    ipcRenderer.invoke('python:apply_transfer_payment', payload),
  createRetentionCobro: payload =>
    ipcRenderer.invoke('python:create_retention_cobro', payload),
  assignTransferenciaAccount: payload =>
    ipcRenderer.invoke('python:assign_transferencia_account', payload),
  previewAbonos: payload => ipcRenderer.invoke('abonos:preview', payload),
  generateAbonos: payload => ipcRenderer.invoke('abonos:generate', payload),
  emailInvoiceLog: () => ipcRenderer.invoke('emails:list_log'),
  emailInvoiceRegister: payload => ipcRenderer.invoke('emails:list_register', payload),
  emailInvoiceBillDetail: payload => ipcRenderer.invoke('emails:bill_detail', payload),
  emailInvoiceCandidates: payload => ipcRenderer.invoke('emails:list_candidates', payload),
  resendInvoiceEmails: payload => ipcRenderer.invoke('emails:resend', payload),
  refreshInvoiceEmailStatus: payload => ipcRenderer.invoke('emails:refresh_status', payload),
  openInvoiceEmailPdf: payload => ipcRenderer.invoke('emails:open_pdf', payload),
  previewCuentaCorriente: payload => ipcRenderer.invoke('cc:preview', payload),
  generateCuentaCorriente: payload => ipcRenderer.invoke('cc:generate', payload),
  previewFacultadBilling: payload => ipcRenderer.invoke('facultad:billing_preview', payload),
  movimientosInitialData: payload => ipcRenderer.invoke('movimientos:initial_data', payload),
  movimientosSearchLocations: payload => ipcRenderer.invoke('movimientos:search_locations', payload),
  movimientosAccountState: payload => ipcRenderer.invoke('movimientos:account_state', payload),
  movimientosVentaItems: payload => ipcRenderer.invoke('movimientos:venta_items', payload),
  movimientosCreditInvoices: payload => ipcRenderer.invoke('movimientos:credit_invoices', payload),
  movimientosAvailableAbonos: payload => ipcRenderer.invoke('movimientos:available_abonos', payload),
  movimientosPendingVentas: payload => ipcRenderer.invoke('movimientos:pending_ventas', payload),
  movimientosSuggestedNumber: payload => ipcRenderer.invoke('movimientos:suggested_number', payload),
  movimientosPreview: payload => ipcRenderer.invoke('movimientos:preview', payload),
  movimientosSave: payload => ipcRenderer.invoke('movimientos:save', payload),
  movimientosPreviewDelete: payload => ipcRenderer.invoke('movimientos:preview_delete', payload),
  movimientosDelete: payload => ipcRenderer.invoke('movimientos:delete', payload),
  previewFiscalBacklog: payload => ipcRenderer.invoke('fiscal:preview_backlog', payload),
  authorizeFiscalBacklog: payload => ipcRenderer.invoke('fiscal:authorize_backlog', payload),
  dispensersInitialData: payload => ipcRenderer.invoke('dispensers:initial_data', payload),
  dispensersSearchLocations: payload => ipcRenderer.invoke('dispensers:search_locations', payload),
  dispensersClientDispensers: payload => ipcRenderer.invoke('dispensers:client_dispensers', payload),
  dispensersDispenser: payload => ipcRenderer.invoke('dispensers:dispenser', payload),
  dispensersPreview: payload => ipcRenderer.invoke('dispensers:preview', payload),
  dispensersSave: payload => ipcRenderer.invoke('dispensers:save', payload)
})

contextBridge.exposeInMainWorld('electronAPI', electronAPI)
