-- Nonunique lookup indexes. No business data is changed.
-- Run once; not during a preview or a delete transaction.
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Ventas') AND name='IX_PATNav_Ventas_NumeroCi')
  CREATE INDEX IX_PATNav_Ventas_NumeroCi ON dbo.Ventas(numero_ci)
    INCLUDE(tipo_comprobante,prefijo,numero,cod_cliente,nro_lugar_entrega);
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.CobrosAplicados') AND name='IX_PATNav_CobrosAplicados_NumeroCi')
  CREATE INDEX IX_PATNav_CobrosAplicados_NumeroCi ON dbo.CobrosAplicados(numero_ci)
    INCLUDE(tipo_comprobante_cobro,prefijo_recibo,numero_recibo,tipo_comprobante,prefijo,numero,importe_aplicado);
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.CobrosAplicados') AND name='IX_PATNav_CobrosAplicados_Recibo')
  CREATE INDEX IX_PATNav_CobrosAplicados_Recibo ON dbo.CobrosAplicados(tipo_comprobante_cobro,prefijo_recibo,numero_recibo)
    INCLUDE(tipo_comprobante,prefijo,numero,numero_ci,importe_aplicado);
SELECT 'ok' status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;
