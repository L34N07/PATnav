-- Cambia exclusivamente MovFisicos y MovFisicosItems. No modifica cobros ni ventas.
-- Mapeo: 469928 -> 468928, 469942 -> 468942, 469945 -> 468945, 469949 -> 468949.
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @map TABLE (anterior int PRIMARY KEY, nuevo int UNIQUE, cliente int, punto int);
INSERT INTO @map VALUES
  (469928,468928,1539,2), (469942,468942,1237,2),
  (469945,468945,476,1), (469949,468949,1564,1);

IF (SELECT COUNT(*) FROM dbo.MovFisicos m WITH (UPDLOCK,HOLDLOCK)
    JOIN @map x ON x.anterior=m.numero_remito AND x.cliente=m.cod_cliente AND x.punto=m.nro_lugar_entrega
    WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0 AND m.fecha_remito=CONVERT(datetime,'20261020',112)) <> 4
  THROW 53901,'Los movimientos originales no coinciden con los revisados.',1;

IF EXISTS (SELECT 1 FROM dbo.MovFisicos m WITH (UPDLOCK,HOLDLOCK)
    JOIN @map x ON x.nuevo=m.numero_remito WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0)
  THROW 53902,'Un numero de destino ya esta ocupado.',1;

IF EXISTS (SELECT 1 FROM dbo.MovFisicosItems m WITH (UPDLOCK,HOLDLOCK)
    JOIN @map x ON x.nuevo=m.numero_remito WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0)
  THROW 53903,'Existen items con un numero de destino.',1;

IF EXISTS (SELECT 1 FROM dbo.MovFisicosEquipos m WITH (UPDLOCK,HOLDLOCK)
    JOIN @map x ON m.numero_remito IN(x.anterior,x.nuevo) WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0)
  THROW 53904,'Existen equipos relacionados; no se modificaron datos.',1;

IF EXISTS (SELECT 1 FROM @map x WHERE
    (SELECT COUNT(*) FROM dbo.MovFisicosItems m WITH (UPDLOCK,HOLDLOCK)
     WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0 AND m.numero_remito=x.anterior)<>2)
  THROW 53905,'Cambio la cantidad de items de un movimiento.',1;

ALTER TABLE dbo.MovFisicosItems NOCHECK CONSTRAINT RefMovFisicos50;

UPDATE m SET numero_remito=x.nuevo
FROM dbo.MovFisicosItems m JOIN @map x ON x.anterior=m.numero_remito
WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0;
DECLARE @items int=@@ROWCOUNT;

UPDATE m SET numero_remito=x.nuevo
FROM dbo.MovFisicos m JOIN @map x ON x.anterior=m.numero_remito
WHERE m.tipo_comprobante='CI' AND m.prefijo_remito=0;
DECLARE @movimientos int=@@ROWCOUNT;

IF @items<>8 OR @movimientos<>4
  THROW 53906,'Cantidad inesperada de registros modificados.',1;

ALTER TABLE dbo.MovFisicosItems WITH CHECK CHECK CONSTRAINT RefMovFisicos50;
COMMIT TRANSACTION;

SELECT @movimientos movimientos_actualizados,@items items_actualizados
FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;
