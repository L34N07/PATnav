const { Worker } = require('node:worker_threads')
const path = require('node:path')

function createAbonoRunner({ runWorker = executeWorker, reportError = error => console.error('Abono email background task:', error) } = {}) {
  let generating = false
  let emailTask = null
  let emailPassRequested = false

  function startEmails() {
    if (generating) return
    if (emailTask) {
      emailPassRequested = true
      return
    }
    emailTask = runWorker('emails').then(result => {
      if (result.error) reportError(result.details)
    }).catch(reportError).finally(() => {
      emailTask = null
      if (emailPassRequested) {
        emailPassRequested = false
        startEmails()
      }
    })
  }

  async function run(action, payload, request) {
    if (action !== 'generate') return runWorker(action, payload, request)
    if (generating) throw new Error('Ya hay un lote de abonos en proceso.')
    generating = true
    try {
      return await runWorker(action, payload, request)
    } finally {
      generating = false
      startEmails()
    }
  }

  return { run, startEmails, isGenerating: () => generating }
}

function executeWorker(action, payload, request) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'abono-worker.js'), { workerData: { action, payload, request } })
    let replied = false
    worker.once('message', message => { replied = true; resolve(message) })
    worker.once('error', reject)
    worker.once('exit', code => {
      if (!replied) reject(new Error(`El proceso de abonos termino sin respuesta (${code}). Revise las autorizaciones antes de repetir el lote.`))
    })
  })
}

module.exports = { createAbonoRunner }
