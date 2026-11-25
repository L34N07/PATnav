DECLARE @cod_cliente INT = 3049;
DECLARE @nro_lugar_entrega INT = 1;

SELECT
    MF.fecha_remito AS fecha,
    MFI.cod_item AS item,
    MFI.cantidad,
    CONCAT(
        RTRIM(MF.tipo_comprobante),
        '/',
        MF.prefijo_remito,
        '/',
        MF.numero_remito
    ) AS numero_ci
FROM dbo.MovFisicos AS MF
INNER JOIN dbo.MovFisicosItems AS MFI
    ON MFI.tipo_comprobante COLLATE DATABASE_DEFAULT = MF.tipo_comprobante COLLATE DATABASE_DEFAULT
    AND MFI.prefijo_remito = MF.prefijo_remito
    AND MFI.numero_remito = MF.numero_remito
WHERE MF.cod_cliente = @cod_cliente
    AND MF.nro_lugar_entrega = @nro_lugar_entrega
ORDER BY
    MF.fecha_remito ASC,
    MF.prefijo_remito ASC,
    MF.numero_remito ASC,
    MFI.nro_orden ASC,
    MFI.cod_item ASC;
