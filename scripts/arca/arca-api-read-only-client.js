const https = require('https')
require('./dotenv-loader')
const { saveEmailEvent } = require('./email-invoice-log')

const BASE_URL = 'https://arca.api.com.ar'

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '')
}

function requestJson({ method, path, apiKey, query, body, headers = {} }) {
  const url = new URL(path, BASE_URL)
  Object.entries(query || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value))
    }
  })

  const bodyText = body ? JSON.stringify(body) : ''

  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          ...headers,
          ...(bodyText
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(bodyText)
              }
            : {})
        },
        timeout: 15000
      },
      res => {
        let responseText = ''
        res.setEncoding('utf8')
        res.on('data', chunk => {
          responseText += chunk
        })
        res.on('end', () => {
          let parsed = null
          try {
            parsed = responseText ? JSON.parse(responseText) : null
          } catch (error) {
            parsed = { raw: responseText }
          }

          resolve({
            statusCode: res.statusCode,
            statusMessage: res.statusMessage,
            body: parsed
          })
        })
      }
    )

    req.on('timeout', () => {
      req.destroy(new Error('Timed out querying arca.api ultimo-comprobante.'))
    })
    req.on('error', reject)

    if (bodyText) {
      req.write(bodyText)
    }
    req.end()
  })
}

async function getUltimoComprobante({
  apiKey = process.env.ARCA_API_KEY,
  environment = 'homologacion',
  representada = process.env.ARCA_REPRESENTADA_CUIT || process.env.PATNAV_ARCA_REPRESENTADA_CUIT,
  ptoVta = 6,
  cbteTipo = 6
} = {}) {
  const resolvedApiKey =
    apiKey ||
    (environment === 'produccion' ? process.env.ARCA_API_KEY_PROD : process.env.ARCA_API_KEY)
  if (!apiKey) {
    apiKey = resolvedApiKey
  }
  if (!apiKey) {
    return {
      ok: false,
      skipped: true,
      reason:
        environment === 'produccion'
          ? 'ARCA_API_KEY_PROD is not set in the environment.'
          : 'ARCA_API_KEY is not set in the environment.'
    }
  }

  const query = {
    environment,
    representada: digitsOnly(representada),
    ptoVta,
    cbteTipo
  }

  let response = await requestJson({
    method: 'GET',
    path: '/api/wsfe/ultimo-comprobante',
    apiKey,
    query
  })

  if (response.statusCode === 404 || response.statusCode === 405) {
    response = await requestJson({
      method: 'POST',
      path: '/api/wsfe/ultimo-comprobante',
      apiKey,
      body: query
    })
  }

  const statusCode = Number(response.statusCode)
  const ok = statusCode >= 200 && statusCode < 300
  const body = response.body || {}
  const ultimo =
    body.cbteNro ??
    body.cbte_nro ??
    body.numero ??
    body.ultimo ??
    body.ultimoComprobante ??
    body.ultimo_comprobante ??
    null
  const ultimoNumber = Number(ultimo)

  return {
    ok,
    statusCode,
    statusMessage: response.statusMessage,
    request: {
      endpoint: `${BASE_URL}/api/wsfe/ultimo-comprobante`,
      environment,
      representada: digitsOnly(representada),
      ptoVta: Number(ptoVta),
      cbteTipo: Number(cbteTipo)
    },
    response: body,
    ultimoComprobante: Number.isFinite(ultimoNumber) ? ultimoNumber : ultimo,
    proximoComprobante: Number.isFinite(ultimoNumber) ? ultimoNumber + 1 : null
  }
}

async function postFactura({
  apiKey,
  payload,
  idempotencyKey
} = {}) {
  const environment = payload && payload.environment
  const resolvedApiKey =
    apiKey ||
    (environment === 'produccion' ? process.env.ARCA_API_KEY_PROD : process.env.ARCA_API_KEY)
  if (!apiKey) {
    apiKey = resolvedApiKey
  }
  if (!apiKey) {
    throw new Error(
      environment === 'produccion'
        ? 'ARCA_API_KEY_PROD is not set in the environment.'
        : 'ARCA_API_KEY is not set in the environment.'
    )
  }
  if (!payload || !['homologacion', 'produccion'].includes(payload.environment)) {
    throw new Error('Invalid ARCA invoice environment.')
  }
  if (!idempotencyKey) {
    throw new Error('An Idempotency-Key is required.')
  }

  const response = await requestJson({
    method: 'POST',
    path: '/api/wsfe/facturas',
    apiKey,
    body: payload,
    headers: {
      'Idempotency-Key': idempotencyKey
    }
  })

  const statusCode = Number(response.statusCode)
  const ok = statusCode >= 200 && statusCode < 300

  const result = {
    ok,
    statusCode,
    statusMessage: response.statusMessage,
    response: response.body
  }
  await saveAutomaticEmailEvent({ apiKey, payload, response: response.body, ok, statusCode })
  return result
}

async function postCreditNote({
  apiKey,
  payload,
  idempotencyKey
} = {}) {
  const environment = payload && payload.environment
  const resolvedApiKey =
    apiKey ||
    (environment === 'produccion' ? process.env.ARCA_API_KEY_PROD : process.env.ARCA_API_KEY)
  if (!apiKey) {
    apiKey = resolvedApiKey
  }
  if (!apiKey) {
    throw new Error(
      environment === 'produccion'
        ? 'ARCA_API_KEY_PROD is not set in the environment.'
        : 'ARCA_API_KEY is not set in the environment.'
    )
  }
  if (!payload || !['homologacion', 'produccion'].includes(payload.environment)) {
    throw new Error('Invalid ARCA credit note environment.')
  }
  if (!idempotencyKey) {
    throw new Error('An Idempotency-Key is required.')
  }

  const response = await requestJson({
    method: 'POST',
    path: '/api/wsfe/notas-credito',
    apiKey,
    body: payload,
    headers: {
      'Idempotency-Key': idempotencyKey
    }
  })

  const statusCode = Number(response.statusCode)
  const ok = statusCode >= 200 && statusCode < 300

  const result = {
    ok,
    statusCode,
    statusMessage: response.statusMessage,
    response: response.body
  }
  await saveAutomaticEmailEvent({ apiKey, payload, response: response.body, ok, statusCode })
  return result
}

async function saveAutomaticEmailEvent({ apiKey, payload, response, ok, statusCode }) {
  if (!payload?.email || ![7, 8].includes(Number(payload.ptoVta))) return

  let recordedResponse = response || {}
  let status = ok ? recordedResponse?.email?.status : 'failed'
  let error = ok ? null : `HTTP ${statusCode}`
  const cbteNro = Number(recordedResponse?.cbteNro ?? recordedResponse?.cbte_nro ?? recordedResponse?.numero)

  // ARCA usually acknowledges the dispatch as "pending" in the authorization
  // response, even when the email has already been delivered.  Reconcile it
  // once before writing the audit entry so the normal log reflects reality.
  if (ok && Number.isInteger(cbteNro) && cbteNro > 0) {
    try {
      const result = await getInvoiceEmailStatus({
        apiKey,
        payload: { ...payload, cbteNro }
      })
      const email = result.response?.email || {}
      if (result.ok && email.status) {
        status = email.status
        recordedResponse = {
          ...recordedResponse,
          ...result.response,
          email: { ...(recordedResponse.email || {}), ...email }
        }
      }
    } catch (_error) {
      // Keep the authorization result (normally pending) if ARCA's follow-up
      // status lookup is temporarily unavailable. Issuing the bill must not
      // fail because the non-critical audit refresh failed.
    }
  }

  saveEmailEvent({
    operation: 'automatico',
    payload,
    response: recordedResponse,
    status,
    error
  })
}

async function sendInvoiceEmail({ apiKey, payload, operation = 'reenvio' } = {}) {
  const environment = payload?.environment || 'produccion'
  const resolvedApiKey = apiKey || (environment === 'produccion' ? process.env.ARCA_API_KEY_PROD : process.env.ARCA_API_KEY)
  if (!resolvedApiKey) throw new Error('ARCA API key is not configured.')
  if (!payload || !['homologacion', 'produccion'].includes(environment)) throw new Error('Invalid ARCA email environment.')

  const response = await requestJson({ method: 'POST', path: '/api/wsfe/comprobante/enviar', apiKey: resolvedApiKey, body: payload })
  const statusCode = Number(response.statusCode)
  const ok = statusCode >= 200 && statusCode < 300
  const result = { ok, statusCode, statusMessage: response.statusMessage, response: response.body }
  saveEmailEvent({
    operation,
    payload,
    response: response.body,
    status: response.body?.email?.status || (ok ? 'sent' : 'failed'),
    error: ok ? null : response.body?.error || response.body?.details || `HTTP ${statusCode}`
  })
  return result
}

async function getInvoiceEmailStatus({ apiKey, payload } = {}) {
  const environment = payload?.environment || 'produccion'
  const resolvedApiKey = apiKey || (environment === 'produccion' ? process.env.ARCA_API_KEY_PROD : process.env.ARCA_API_KEY)
  if (!resolvedApiKey) throw new Error('ARCA API key is not configured.')
  if (!payload || !['homologacion', 'produccion'].includes(environment)) throw new Error('Invalid ARCA email environment.')
  const response = await requestJson({ method: 'POST', path: '/api/wsfe/comprobante', apiKey: resolvedApiKey, body: payload })
  return { ok: Number(response.statusCode) >= 200 && Number(response.statusCode) < 300, statusCode: response.statusCode, response: response.body }
}

async function getInvoicePdfUrl({ apiKey, payload } = {}) {
  const environment = payload?.environment || 'produccion'
  const resolvedApiKey = apiKey || (environment === 'produccion' ? process.env.ARCA_API_KEY_PROD : process.env.ARCA_API_KEY)
  if (!resolvedApiKey) throw new Error('ARCA API key is not configured.')
  if (!payload || !['homologacion', 'produccion'].includes(environment)) throw new Error('Invalid ARCA PDF environment.')
  const response = await requestJson({ method: 'POST', path: '/api/wsfe/comprobante/pdf', apiKey: resolvedApiKey, body: payload })
  const body = response.body || {}
  const url = body.pdfUrl || body.pdf_url || body.url || null
  return { ok: Number(response.statusCode) >= 200 && Number(response.statusCode) < 300 && Boolean(url), statusCode: response.statusCode, url, response: body }
}

module.exports = {
  getUltimoComprobante,
  postFactura,
  postCreditNote,
  sendInvoiceEmail,
  getInvoiceEmailStatus,
  getInvoicePdfUrl
}
