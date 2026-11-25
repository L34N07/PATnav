const { Worker } = require('node:worker_threads')
const path = require('node:path')

function runMovementDeletion(action, payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'movement-deletion-worker.js'), {
      workerData: { action, payload }
    })
    let replied = false
    worker.once('message', message => {
      replied = true
      resolve(message)
    })
    worker.once('error', reject)
    worker.once('exit', code => {
      if (!replied) reject(new Error(`El proceso de eliminacion termino sin respuesta (${code}).`))
    })
    // Never terminate a worker on navigation: a deletion may be committing.
  })
}

module.exports = { runMovementDeletion }
