SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

CREATE OR ALTER PROCEDURE dbo.modificar_cobros_impagos
AS
BEGIN
    SET NOCOUNT ON;
    SET ROWCOUNT 0;
    SET XACT_ABORT ON;

    ;WITH Apl AS (
        SELECT
            v.tipo_comprobante,
            v.prefijo,
            v.numero,
            SUM(ca.importe_aplicado) AS imp_apl,
            CASE WHEN MAX(CASE WHEN ca.tipo_comprobante_cobro IN ('NA', 'NB') THEN 1 ELSE 0 END) = 1
                THEN 1 ELSE 0 END AS has_nota_credito
        FROM dbo.Ventas AS v
        JOIN dbo.CobrosAplicados AS ca
          ON ca.tipo_comprobante = v.tipo_comprobante
         AND ca.prefijo = v.prefijo
         AND ca.numero = v.numero
        WHERE v.fecha_operacion > CONVERT(datetime, '20231231', 112)
        GROUP BY v.tipo_comprobante, v.prefijo, v.numero
    ),
    Tot AS (
        SELECT
            vi.tipo_comprobante,
            vi.prefijo,
            vi.numero,
            COALESCE(SUM(vi.importe), 0) AS imp_total
        FROM dbo.VentasItems AS vi
        GROUP BY vi.tipo_comprobante, vi.prefijo, vi.numero
    )
    UPDATE v
    SET v.Mcampo_control = CASE
        WHEN a.has_nota_credito = 1 THEN N'N'
        WHEN v.Mcampo_control IS NOT NULL THEN v.Mcampo_control
        WHEN ABS(a.imp_apl - t.imp_total) <= 10.0 THEN N'P'
        WHEN t.imp_total < a.imp_apl THEN N'E'
        ELSE NULL
    END
    FROM dbo.Ventas AS v
    JOIN Apl AS a
      ON a.tipo_comprobante = v.tipo_comprobante
     AND a.prefijo = v.prefijo
     AND a.numero = v.numero
    JOIN Tot AS t
      ON t.tipo_comprobante = v.tipo_comprobante
     AND t.prefijo = v.prefijo
     AND t.numero = v.numero
    WHERE v.fecha_operacion > CONVERT(datetime, '20231231', 112)
      AND (a.has_nota_credito = 1 OR v.Mcampo_control IS NULL);

    -- Las NC emitidas ya representan una factura anulada, aunque no tengan
    -- cobros aplicados. No se altera una NC que ya fue clasificada manualmente.
    UPDATE dbo.Ventas
    SET Mcampo_control = N'N'
    WHERE LTRIM(RTRIM(tipo_comprobante)) IN ('NA', 'NB')
      AND NULLIF(LTRIM(RTRIM(Mcampo_control)), '') IS NULL;
END;
GO
