const FISCAL_TYPES = ['FA', 'FB', 'FC', 'NA', 'NB', 'NC']

function sqlString(value) {
  return String(value ?? '').replace(/'/g, "''")
}

/**
 * Makes Talonario catch up with authorized invoices and reserved FA/FB-8 numbers.
 * It is deliberately monotonic: a local number that is already ahead is never
 * reduced, because ARCA remains the authority for the next fiscal number.
 */
function syncAuthorizedFiscalTalonarios(sql, { tipos = FISCAL_TYPES } = {}) {
  if (!sql?.executeWriteBatch) {
    throw new Error('Conexion SQL no disponible para sincronizar Talonario.')
  }

  const normalizedTypes = [...new Set(tipos
    .map(tipo => String(tipo || '').trim().toUpperCase())
    .filter(tipo => FISCAL_TYPES.includes(tipo)))]
  if (!normalizedTypes.length) {
    return []
  }

  const typeList = normalizedTypes.map(tipo => `'${sqlString(tipo)}'`).join(', ')
  return sql.executeWriteBatch(`
SET XACT_ABORT ON;
BEGIN TRANSACTION;

;WITH autorizados AS (
  SELECT
    LTRIM(RTRIM(v.tipo_comprobante)) AS tipo_comprobante,
    CAST(v.prefijo AS int) AS prefijo,
    MAX(CAST(v.numero AS int)) AS maximo_autorizado
  FROM dbo.Ventas AS v WITH (UPDLOCK, HOLDLOCK)
  WHERE LTRIM(RTRIM(v.tipo_comprobante)) IN (${typeList})
    AND (NULLIF(LTRIM(RTRIM(COALESCE(v.cae, ''))), '') IS NOT NULL
      OR (LTRIM(RTRIM(v.tipo_comprobante)) IN ('FA', 'FB') AND v.prefijo = 8))
  GROUP BY LTRIM(RTRIM(v.tipo_comprobante)), CAST(v.prefijo AS int)
)
UPDATE t
SET ult_numero = CASE
  WHEN COALESCE(CAST(t.ult_numero AS int), 0) < a.maximo_autorizado THEN a.maximo_autorizado
  ELSE t.ult_numero
END
FROM dbo.Talonario AS t
INNER JOIN autorizados AS a
  ON LTRIM(RTRIM(t.tipo_comprobante)) = a.tipo_comprobante
 AND CAST(t.prefijo AS int) = a.prefijo;

COMMIT TRANSACTION;

;WITH autorizados AS (
  SELECT
    LTRIM(RTRIM(v.tipo_comprobante)) AS tipo_comprobante,
    CAST(v.prefijo AS int) AS prefijo,
    MAX(CAST(v.numero AS int)) AS maximo_autorizado
  FROM dbo.Ventas AS v
  WHERE LTRIM(RTRIM(v.tipo_comprobante)) IN (${typeList})
    AND NULLIF(LTRIM(RTRIM(COALESCE(v.cae, ''))), '') IS NOT NULL
  GROUP BY LTRIM(RTRIM(v.tipo_comprobante)), CAST(v.prefijo AS int)
)
SELECT
  a.tipo_comprobante AS tipo,
  a.prefijo,
  CAST(t.ult_numero AS int) AS ult_numero,
  a.maximo_autorizado
FROM autorizados AS a
INNER JOIN dbo.Talonario AS t
  ON LTRIM(RTRIM(t.tipo_comprobante)) = a.tipo_comprobante
 AND CAST(t.prefijo AS int) = a.prefijo
ORDER BY a.tipo_comprobante, a.prefijo
FOR JSON PATH, INCLUDE_NULL_VALUES;
`)
}

function ensureFiscalTalonarioGuard(sql) {
  if (!sql?.executeWriteBatch) {
    throw new Error('Conexion SQL no disponible para proteger Talonario.')
  }

  return sql.executeWriteBatch(`
CREATE OR ALTER TRIGGER dbo.trg_Ventas_SincronizarTalonarioFiscal
ON dbo.Ventas
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;

  -- Deleted contains the original FA/FB when a sale is converted to an NC.
  -- Its number stays consumed even though it no longer exists in Ventas.
  ;WITH cambios AS (
    SELECT tipo_comprobante, prefijo, numero, cae FROM inserted
    UNION ALL
    SELECT tipo_comprobante, prefijo, numero, cae FROM deleted
  ), series_tocadas AS (
    SELECT
      LTRIM(RTRIM(i.tipo_comprobante)) AS tipo_comprobante,
      CAST(i.prefijo AS int) AS prefijo
    FROM cambios AS i
    WHERE LTRIM(RTRIM(i.tipo_comprobante)) IN ('FA', 'FB', 'FC', 'NA', 'NB', 'NC')
      AND (NULLIF(LTRIM(RTRIM(COALESCE(i.cae, ''))), '') IS NOT NULL
        OR (LTRIM(RTRIM(i.tipo_comprobante)) IN ('FA', 'FB') AND i.prefijo = 8))
    GROUP BY LTRIM(RTRIM(i.tipo_comprobante)), CAST(i.prefijo AS int)
  ), numeros_consumidos AS (
    SELECT tipo_comprobante, prefijo, numero, cae FROM dbo.Ventas
    UNION ALL
    SELECT tipo_comprobante, prefijo, numero, cae FROM cambios
  ), autorizados AS (
    SELECT
      LTRIM(RTRIM(v.tipo_comprobante)) AS tipo_comprobante,
      CAST(v.prefijo AS int) AS prefijo,
      MAX(CAST(v.numero AS int)) AS maximo_autorizado
    FROM numeros_consumidos AS v
    INNER JOIN series_tocadas AS s
      ON LTRIM(RTRIM(v.tipo_comprobante)) = s.tipo_comprobante
     AND CAST(v.prefijo AS int) = s.prefijo
    WHERE NULLIF(LTRIM(RTRIM(COALESCE(v.cae, ''))), '') IS NOT NULL
      OR (LTRIM(RTRIM(v.tipo_comprobante)) IN ('FA', 'FB') AND v.prefijo = 8)
    GROUP BY LTRIM(RTRIM(v.tipo_comprobante)), CAST(v.prefijo AS int)
  )
  UPDATE t
  SET ult_numero = CASE
    WHEN COALESCE(CAST(t.ult_numero AS int), 0) < a.maximo_autorizado THEN a.maximo_autorizado
    ELSE t.ult_numero
  END
  FROM dbo.Talonario AS t
  INNER JOIN autorizados AS a
    ON LTRIM(RTRIM(t.tipo_comprobante)) = a.tipo_comprobante
   AND CAST(t.prefijo AS int) = a.prefijo;
END;
`)
}

module.exports = {
  FISCAL_TYPES,
  ensureFiscalTalonarioGuard,
  syncAuthorizedFiscalTalonarios
}
