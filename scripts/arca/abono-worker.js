const { parentPort, workerData } = require('node:worker_threads')
const { previewAbonos, generateAbonos, buildRuntime } = require('./abono-worker-runtime')
const { AbonoEmailOutbox, drainAbonoEmails } = require('./abono-email-outbox')
const { sendInvoiceEmail, getInvoiceEmailStatus } = require('./arca-api-read-only-client')

async function main() {
  const { action, payload, request } = workerData
  if (action === 'preview') return previewAbonos(payload, request)
  if (action === 'generate') return generateAbonos(payload, request)
  if (action === 'emails') {
    const outbox = new AbonoEmailOutbox()
    if (!outbox.pending().length) return { results: [] }
    const { sql } = buildRuntime({ environment: 'produccion' })
    return { results: await drainAbonoEmails({ outbox, sql, send: sendInvoiceEmail, status: getInvoiceEmailStatus }) }
  }
  throw new Error('Operacion de abonos invalida.')
}

main().then(result => parentPort.postMessage(result)).catch(error => {
  parentPort.postMessage({ error: 'abonos_worker_failed', details: error.message })
})
