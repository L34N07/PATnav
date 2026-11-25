const { parentPort, workerData } = require('node:worker_threads')
const { LocalSqlServer, PythonOdbcSqlServer } = require('./local-sql-server')
const { MovimientosRepository, MovimientosService } = require('./movimientos-repository')
const { getArcaRuntimeConfig, assertRuntimeDatabase } = require('./arca-runtime-config')

try {
  const { action, payload } = workerData
  if (!['previewDeleteMovement', 'deleteMovement'].includes(action)) {
    throw new Error('Operacion de eliminacion no valida.')
  }
  const runtime = getArcaRuntimeConfig(payload?.environment || 'produccion')
  const sql = runtime.sqlMode === 'python-odbc'
    ? new PythonOdbcSqlServer({ database: runtime.sql.database })
    : new LocalSqlServer()
  const db = sql.getConnectionSummary()
  assertRuntimeDatabase({ runtime, sqlSummary: db })
  const service = new MovimientosService({ repository: new MovimientosRepository(sql) })
  parentPort.postMessage({ environment: runtime.environment, db, result: service[action](payload || {}) })
} catch (error) {
  parentPort.postMessage({ error: 'movimientos_failed', details: error.message })
}
