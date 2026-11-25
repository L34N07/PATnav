CREATE OR ALTER PROCEDURE [dbo].[traer_movimientos_cliente]
    @cod_cliente INT,
    @subcodigo INT
AS
BEGIN
    SET ROWCOUNT 0;
    SET NOCOUNT ON;

    IF OBJECT_ID('tempdb..#Docs') IS NOT NULL DROP TABLE #Docs;

    SELECT DISTINCT
        MF.tipo_comprobante,
        MF.prefijo_remito,
        MF.numero_remito,
        MF.fecha_remito
    INTO #Docs
    FROM dbo.MovFisicos AS MF
    WHERE MF.cod_cliente = @cod_cliente
        AND MF.nro_lugar_entrega = @subcodigo
        AND MF.fecha_remito >= DATEADD(YEAR, -1, GETDATE());

    SELECT
        D.fecha_remito,
        D.numero_remito,
        I.cod_item,
        I.cantidad,
        COALESCE(I.INFOEXTRA, N'') AS INFOEXTRA,
        D.prefijo_remito,
        D.tipo_comprobante,
        I.nro_orden,
        I.ultimo_stock
    FROM #Docs AS D
    INNER JOIN dbo.MovFisicosItems AS I
        ON I.tipo_comprobante COLLATE DATABASE_DEFAULT = D.tipo_comprobante COLLATE DATABASE_DEFAULT
        AND I.prefijo_remito = D.prefijo_remito
        AND I.numero_remito = D.numero_remito
    ORDER BY D.fecha_remito DESC, D.numero_remito DESC, I.nro_orden, I.cod_item;
END
