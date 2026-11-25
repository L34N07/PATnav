DECLARE @cod_cliente INT = 3049;
DECLARE @nro_lugar_entrega INT = 1;

SELECT
    MFI.cod_item AS item,
    SUM(MFI.cantidad) AS cantidad_total
FROM dbo.MovFisicos AS MF
INNER JOIN dbo.MovFisicosItems AS MFI
    ON MFI.tipo_comprobante COLLATE DATABASE_DEFAULT = MF.tipo_comprobante COLLATE DATABASE_DEFAULT
    AND MFI.prefijo_remito = MF.prefijo_remito
    AND MFI.numero_remito = MF.numero_remito
WHERE MF.cod_cliente = @cod_cliente
    AND MF.nro_lugar_entrega = @nro_lugar_entrega
GROUP BY MFI.cod_item
ORDER BY MFI.cod_item;
