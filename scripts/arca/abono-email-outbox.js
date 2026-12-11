const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

function outboxDirectory() {
  return process.env.PATNAV_EMAIL_OUTBOX_PATH || path.join(path.dirname(process.env.PATNAV_EMAIL_LOG_PATH || path.resolve('records/invoice-email-log.json')), 'abono-email-outbox')
}

class AbonoEmailOutbox {
  constructor(directory = outboxDirectory()) {
    this.directory = directory
  }

  write(job) {
    fs.mkdirSync(this.directory, { recursive: true })
    const destination = path.join(this.directory, `${job.id}.json`)
    const temporary = `${destination}.${randomUUID()}.tmp`
    fs.writeFileSync(temporary, JSON.stringify(job, null, 2), 'utf8')
    fs.renameSync(temporary, destination)
    return job
  }

  prepare(preview) {
    const source = preview.authorizationPreview.payload
    if (!source.email || ![7, 8].includes(Number(source.ptoVta))) return null
    const id = createHash('sha256').update(preview.abono.idempotencyKey).digest('hex')
    const filename = path.join(this.directory, `${id}.json`)
    let previous = null
    try { previous = JSON.parse(fs.readFileSync(filename, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return this.write({
      ...previous,
      id,
      createdAt: previous?.createdAt || new Date().toISOString(),
      state: previous?.state || 'prepared',
      payload: { environment: source.environment, representada: source.representada, ptoVta: source.ptoVta, cbteTipo: source.cbteTipo, email: source.email },
      abono: preview.abono
    })
  }

  authorized(job, approval) {
    if (!job) return null
    Object.assign(job, { state: 'awaiting_save', approval, payload: { ...job.payload, cbteNro: approval.cbteNro } })
    return this.write(job)
  }

  committed(job) {
    if (job) this.write({ ...job, state: 'queued', committedAt: new Date().toISOString() })
  }

  pending() {
    let files
    try { files = fs.readdirSync(this.directory) } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    return files.filter(file => /^[a-f0-9]{64}\.json$/.test(file))
      .map(file => JSON.parse(fs.readFileSync(path.join(this.directory, file), 'utf8')))
      .filter(job => ['queued', 'awaiting_save', 'sending'].includes(job.state))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
}

// The worker calls this only after billing has finished. Recheck the committed
// invoice so an authorization interrupted before INSERT can never be emailed.
async function drainAbonoEmails({ outbox, sql, send, status }) {
  const results = []
  for (const job of outbox.pending()) {
    try {
      const tipo = ({ 1: 'FA', 6: 'FB' })[Number(job.payload.cbteTipo)]
      const point = Number(job.payload.ptoVta)
      const number = Number(job.payload.cbteNro)
      const client = Number(job.abono.codCliente)
      const location = Number(job.abono.nroLugarEntrega)
      if (!tipo || ![7, 8].includes(point) || ![number, client, location].every(value => Number.isInteger(value) && value > 0)) throw new Error('Identidad de email pendiente invalida.')
      const rows = sql.queryJson(`SELECT v.cae, SUM(vi.importe) AS total FROM dbo.Ventas v JOIN dbo.VentasItems vi ON vi.tipo_comprobante=v.tipo_comprobante AND vi.prefijo=v.prefijo AND vi.numero=v.numero WHERE v.tipo_comprobante='${tipo}' AND v.prefijo=${point} AND v.numero=${number} AND v.cod_cliente=${client} AND v.nro_lugar_entrega=${location} GROUP BY v.cae FOR JSON PATH;`) || []
      const total = job.abono.items.reduce((sum, item) => sum + Number(item.importeBruto), 0)
      if (rows.length !== 1 || String(rows[0].cae).trim() !== String(job.approval.cae).trim() || Math.abs(Number(rows[0].total) - total) > 0.01) {
        results.push({ id: job.id, state: 'awaiting_save' })
        continue
      }
      // After an interrupted send, inspect the server before retrying it.
      if (job.state === 'sending') {
        const check = await status({ payload: job.payload })
        if (!check.ok) throw new Error(`No se pudo comprobar el envio anterior (HTTP ${check.statusCode}).`)
        if (['sent', 'delivered', 'pending'].includes(check.response?.email?.status)) {
          outbox.write({ ...job, state: 'done', emailStatus: check.response.email.status })
          results.push({ id: job.id, state: 'done' })
          continue
        }
      }
      outbox.write({ ...job, state: 'sending' })
      const sent = await send({ payload: job.payload, operation: 'automatico' })
      if (!sent.ok) throw new Error(`HTTP ${sent.statusCode}: ${JSON.stringify(sent.response)}`)
      outbox.write({ ...job, state: 'done', emailStatus: sent.response?.email?.status || 'sent', sentAt: new Date().toISOString() })
      results.push({ id: job.id, state: 'done' })
    } catch (error) {
      // A timeout may mean the server did send it. Retain 'sending' so the
      // next app launch checks delivery before attempting another send.
      const current = JSON.parse(fs.readFileSync(path.join(outbox.directory, `${job.id}.json`), 'utf8'))
      outbox.write({ ...current, error: error.message })
      results.push({ id: job.id, error: error.message })
    }
  }
  return results
}

module.exports = { AbonoEmailOutbox, drainAbonoEmails }
