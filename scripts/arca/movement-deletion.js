function joinKey(left, right, receipt = false) {
  const keys = receipt ? ['tipo_comprobante_cobro', 'prefijo_recibo', 'numero_recibo'] : ['tipo_comprobante', 'prefijo', 'numero']
  return keys.map(key => `${left}.${key}=${right}.${key}`).join(' AND ')
}

const DELETE_CATEGORIES = ['ventas', 'movimientos', 'cobros']

class MovementDeletion {
  constructor(sql, { tipo, pref, num, client, location, deleteCategories = DELETE_CATEGORIES }) {
    if (!Array.isArray(deleteCategories) || !deleteCategories.length || deleteCategories.some(value => !DELETE_CATEGORIES.includes(value))) {
      throw new Error('Seleccione al menos un tipo valido: ventas, movimientos o cobros.')
    }
    this.categories = new Set(deleteCategories)
    Object.assign(this, { sql, tipo, pref, num, client, location })
  }

  scope(lock = false) {
    const { tipo, pref, num } = this
    const hint = lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''
    const physical = this.categories.has('movimientos') ? 1 : 0
    const sales = this.categories.has('ventas') ? 1 : 0
    const receipts = this.categories.has('cobros') ? 1 : 0
    return `WITH matching_physical AS (
      SELECT * FROM dbo.MovFisicos ${hint}
      WHERE tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num}
    ), physical AS (SELECT * FROM matching_physical WHERE ${physical}=1), matching_sales AS (
      SELECT * FROM dbo.Ventas ${hint}
      WHERE tipo_comprobante='${tipo}' AND prefijo=${pref} AND numero=${num}
      UNION ALL
      SELECT * FROM dbo.Ventas ${hint}
      WHERE '${tipo}'='CI' AND numero_ci=${num}
        AND NOT (tipo_comprobante='${tipo}' AND prefijo=${pref} AND numero=${num})
    ), sales AS (SELECT * FROM matching_sales WHERE ${sales}=1), fiscal_sales AS (
      SELECT * FROM matching_sales WHERE (${sales}=1 OR ${physical}=1)
        AND (tipo_comprobante IN('FA','FB','NA','NB','NC') OR NULLIF(LTRIM(RTRIM(cae)),'') IS NOT NULL)
    ), matching_receipts AS (
      SELECT * FROM dbo.Cobros ${hint}
      WHERE tipo_comprobante_cobro='${tipo}' AND prefijo_recibo=${pref} AND numero_recibo=${num}
    ), direct_receipts AS (SELECT * FROM matching_receipts WHERE ${receipts}=1), applications AS (
      SELECT a.* FROM dbo.CobrosAplicados a ${hint}
      INNER JOIN sales v ON ${joinKey('v', 'a')}
      UNION ALL
      SELECT a.* FROM dbo.CobrosAplicados a ${hint}
      INNER JOIN direct_receipts c ON ${joinKey('c', 'a', true)}
      WHERE NOT EXISTS (SELECT 1 FROM sales v WHERE ${joinKey('v', 'a')})
      UNION ALL
      SELECT a.* FROM dbo.CobrosAplicados a ${hint}
      WHERE ${receipts}=1 AND '${tipo}'='CI' AND a.numero_ci=${num}
        AND NOT EXISTS (SELECT 1 FROM sales v WHERE ${joinKey('v', 'a')})
        AND NOT EXISTS (SELECT 1 FROM direct_receipts c WHERE ${joinKey('c', 'a', true)})
    ), receipt_keys AS (
      SELECT tipo_comprobante_cobro,prefijo_recibo,numero_recibo FROM direct_receipts
      UNION
      SELECT tipo_comprobante_cobro,prefijo_recibo,numero_recibo FROM applications
    ), receipts AS (
      SELECT c.* FROM dbo.Cobros c ${hint}
      INNER JOIN receipt_keys k ON ${joinKey('c', 'k', true)}
      WHERE ${receipts}=1
      AND NOT EXISTS (
        SELECT 1 FROM dbo.CobrosAplicados remaining ${hint}
        WHERE ${joinKey('c', 'remaining', true)} AND NOT EXISTS (
          SELECT 1 FROM applications a WHERE ${joinKey('a', 'remaining', true)} AND ${joinKey('a', 'remaining')}
        )
      )
    ), owners AS (
      SELECT cod_cliente,nro_lugar_entrega,fecha_remito AS fecha FROM matching_physical
      UNION ALL SELECT cod_cliente,nro_lugar_entrega,fecha_operacion FROM matching_sales
      UNION ALL SELECT cod_cliente,nro_lugar_entrega,fecha_recibo FROM matching_receipts
      UNION ALL SELECT c.cod_cliente,c.nro_lugar_entrega,c.fecha_recibo
      FROM dbo.Cobros c ${hint} WHERE EXISTS (
        SELECT 1 FROM applications a WHERE '${tipo}'='CI' AND a.numero_ci=${num} AND ${joinKey('a', 'c', true)}
      )
    )`
  }

  preview() {
    const { tipo, pref, num, client, location } = this
    const result = this.sql.queryJson(`SET NOCOUNT ON;
${this.scope()}
SELECT
  JSON_QUERY((SELECT * FROM owners FOR JSON PATH)) owners,
  JSON_QUERY((SELECT TOP(1) '${tipo}' tipo_comprobante,${pref} prefijo_remito,${num} numero_remito,
    CONVERT(varchar(10),o.fecha,23) fecha,o.cod_cliente,o.nro_lugar_entrega,RTRIM(c.razon_social) razon_social
    FROM owners o LEFT JOIN dbo.Cliente c ON c.cod_cliente=o.cod_cliente FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)) movement,
  JSON_QUERY((SELECT v.* FROM sales v FOR JSON PATH,INCLUDE_NULL_VALUES)) linkedVentas,
  JSON_QUERY((SELECT * FROM fiscal_sales FOR JSON PATH,INCLUDE_NULL_VALUES)) fiscalLinkedVentas,
  JSON_QUERY((SELECT * FROM receipts FOR JSON PATH,INCLUDE_NULL_VALUES)) receipts,
  JSON_QUERY((SELECT * FROM applications FOR JSON PATH,INCLUDE_NULL_VALUES)) applications,
  JSON_QUERY((SELECT mi.*,RTRIM(i.denominacion) item FROM dbo.MovFisicosItems mi
    LEFT JOIN dbo.Item i ON i.cod_item=mi.cod_item
    WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND mi.tipo_comprobante='${tipo}' AND mi.prefijo_remito=${pref} AND mi.numero_remito=${num}
    ORDER BY mi.nro_orden FOR JSON PATH,INCLUDE_NULL_VALUES)) items,
  JSON_QUERY((SELECT
    (SELECT COUNT(*) FROM physical) movfisicos,
    (SELECT COUNT(*) FROM dbo.MovFisicosItems WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num}) movfisicos_items,
    (SELECT COUNT(*) FROM dbo.MovFisicosEquipos WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num}) movfisicos_equipos,
    (SELECT COUNT(*) FROM sales) ventas,
    (SELECT COUNT(*) FROM dbo.VentasItems vi JOIN sales v ON ${joinKey('vi','v')}) ventas_items,
    (SELECT COUNT(*) FROM receipts) cobros,
    (SELECT COUNT(*) FROM applications) cobros_aplicados,
    (SELECT COUNT(*) FROM dbo.Retenciones r JOIN receipts c ON ${joinKey('r','c',true)}) retenciones,
    (SELECT COUNT(*) FROM dbo.CobrosImportes r JOIN receipts c ON ${joinKey('r','c',true)}) cobros_importes
    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)) dependencies
FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES;`)
    if (!result?.owners?.length) throw new Error('No hay movimientos, ventas ni cobros para ese comprobante.')
    if (result.owners.some(row => Number(row.cod_cliente) !== client || Number(row.nro_lugar_entrega) !== location)) {
      throw new Error('El comprobante tiene registros de otro cliente o punto. No se puede eliminar desde esta seleccion.')
    }
    const linkedVentas = result.linkedVentas || []
    return {
      ...result,
      linkedVentas,
      linkedVenta: linkedVentas[0] || null,
      fiscalLinkedVentas: result.fiscalLinkedVentas || [],
      emptySelection: !['movfisicos','ventas','cobros','cobros_aplicados'].some(key => Number(result.dependencies?.[key]) > 0)
    }
  }

  execute() {
    const { tipo, pref, num, client, location } = this
    return this.sql.executeWriteBatch(`SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;
${this.scope(true)}
SELECT * INTO #owners FROM owners;
IF NOT EXISTS(SELECT 1 FROM #owners)
  THROW 52009,'No hay movimientos, ventas ni cobros para ese comprobante.',1;
IF EXISTS(SELECT 1 FROM #owners WHERE cod_cliente<>${client} OR nro_lugar_entrega<>${location} OR cod_cliente IS NULL OR nro_lugar_entrega IS NULL)
  THROW 52014,'El comprobante tiene registros de otro cliente o punto.',1;
${this.scope(true)}
SELECT * INTO #sales FROM sales;
DECLARE @fiscal int;
${this.scope(true)}
SELECT @fiscal=COUNT(*) FROM fiscal_sales;
IF @fiscal>0
  THROW 52010,'El CI esta vinculado a una factura fiscal. Debe regularizarse con nota de credito.',1;
${this.scope(true)}
SELECT * INTO #applications FROM applications;
${this.scope(true)}
SELECT * INTO #receipts FROM receipts;
IF NOT EXISTS(SELECT 1 FROM #sales) AND NOT EXISTS(SELECT 1 FROM #applications) AND NOT EXISTS(SELECT 1 FROM #receipts)
  AND NOT EXISTS(SELECT 1 FROM dbo.MovFisicos WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num})
  THROW 52015,'No hay registros del tipo seleccionado para eliminar.',1;

DELETE a FROM dbo.CobrosAplicados a JOIN #applications d ON ${joinKey('a','d',true)} AND ${joinKey('a','d')};
DECLARE @applications int=@@ROWCOUNT;
DELETE r FROM dbo.Retenciones r JOIN #receipts c ON ${joinKey('r','c',true)};
DECLARE @retenciones int=@@ROWCOUNT;
DELETE r FROM dbo.CobrosImportes r JOIN #receipts c ON ${joinKey('r','c',true)};
DECLARE @importes int=@@ROWCOUNT;
DELETE c FROM dbo.Cobros c JOIN #receipts d ON ${joinKey('c','d',true)};
DECLARE @receipts int=@@ROWCOUNT;
DELETE vi FROM dbo.VentasItems vi JOIN #sales v ON ${joinKey('vi','v')};
DECLARE @items int=@@ROWCOUNT;
DELETE v FROM dbo.Ventas v JOIN #sales d ON ${joinKey('v','d')};
DECLARE @sales int=@@ROWCOUNT;

-- Only surviving invoices affected by these applications can change payment status.
UPDATE v SET Mcampo_control=CASE WHEN totals.total>0 AND paid.total>=totals.total THEN 'P' ELSE NULL END
FROM dbo.Ventas v
OUTER APPLY (SELECT SUM(importe) total FROM dbo.VentasItems vi WHERE ${joinKey('vi','v')}) totals
OUTER APPLY (SELECT SUM(importe_aplicado) total FROM dbo.CobrosAplicados a WHERE ${joinKey('a','v')}) paid
WHERE EXISTS(SELECT 1 FROM #applications a WHERE ${joinKey('a','v')})
  AND v.tipo_comprobante NOT IN('NA','NB','NC')
  AND (v.Mcampo_control IS NULL OR LTRIM(RTRIM(v.Mcampo_control))='P');
DECLARE @balances int=@@ROWCOUNT;

DELETE FROM dbo.MovFisicosEquipos WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num};
DECLARE @equipment int=@@ROWCOUNT;
DELETE FROM dbo.MovFisicosItems WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num};
DECLARE @physical_items int=@@ROWCOUNT;
DELETE FROM dbo.MovFisicos WHERE ${this.categories.has('movimientos') ? 1 : 0}=1 AND tipo_comprobante='${tipo}' AND prefijo_remito=${pref} AND numero_remito=${num};
DECLARE @physical int=@@ROWCOUNT;
COMMIT TRANSACTION;
SELECT 'ok' status,'${tipo}' tipo_comprobante,${pref} prefijo,${num} numero,
  @physical movfisicos_eliminados,@physical_items movfisicos_items_eliminados,@equipment movfisicos_equipos_eliminados,
  @sales ventas_eliminadas,@items ventas_items_eliminados,@applications cobros_aplicados_eliminados,@receipts cobros_eliminados,
  @retenciones retenciones_eliminadas,@importes cobros_importes_eliminados,@balances saldos_recalculados
FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;`)
  }
}

module.exports = { MovementDeletion }
