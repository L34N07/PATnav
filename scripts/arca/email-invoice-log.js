const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const LOG_FILE_NAME = 'invoice-email-log.json'
const MAX_ENTRIES = 10000

function logPath() {
  return process.env.PATNAV_EMAIL_LOG_PATH || path.resolve(process.cwd(), 'records', LOG_FILE_NAME)
}

function readEntries() {
  try {
    const raw = fs.readFileSync(logPath(), 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch (error) {
    return []
  }
}

function writeEntries(entries) {
  const destination = logPath()
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  const temporary = `${destination}.${process.pid}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(entries.slice(-MAX_ENTRIES), null, 2), 'utf8')
  fs.renameSync(temporary, destination)
}

function documentType(cbteTipo) {
  return ({ 1: 'FA', 3: 'NA', 6: 'FB', 8: 'NB' })[Number(cbteTipo)] || String(cbteTipo || '')
}

function saveEmailEvent({ operation, payload, response, status, error } = {}) {
  const body = response || {}
  const email = body.email || {}
  const number = Number(body.cbteNro ?? body.cbte_nro ?? body.numero ?? payload?.cbteNro)
  const entry = {
    id: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    operation: operation || 'automatico',
    environment: payload?.environment || 'produccion',
    representada: String(payload?.representada || ''),
    tipo: documentType(payload?.cbteTipo),
    cbteTipo: Number(payload?.cbteTipo),
    prefijo: Number(payload?.ptoVta),
    numero: Number.isFinite(number) ? number : null,
    destinatario: String(email.to || payload?.email || '').trim() || null,
    estado: String(status || email.status || (error ? 'failed' : 'pending')).trim(),
    error: error ? String(error) : (email.error ? String(email.error) : null),
    pdfUrl: body.pdfUrl || body.pdf_url || null
  }
  try {
    const entries = readEntries()
    entries.push(entry)
    writeEntries(entries)
    return entry
  } catch (error) {
    // This audit trail is useful but must never make an ARCA-authorized
    // invoice look failed or stop it from being saved in NAVIERA.
    console.error('Could not persist local invoice-email log:', error.message)
    return null
  }
}

function listEmailEvents() {
  return readEntries().sort((left, right) => String(right.occurredAt).localeCompare(String(left.occurredAt)))
}

function updateEmailEvent(id, changes) {
  const entries = readEntries()
  const index = entries.findIndex(entry => entry.id === id)
  if (index < 0) return null
  entries[index] = { ...entries[index], ...changes, checkedAt: new Date().toISOString() }
  writeEntries(entries)
  return entries[index]
}

module.exports = { saveEmailEvent, listEmailEvents, updateEmailEvent }
