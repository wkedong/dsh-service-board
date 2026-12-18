/**
 * Service board — Host half.
 *
 * Observes the Host's background-job registry, PTY terminal registry and
 * workspace registry, adds a read-only scan of the local listening sockets,
 * and serves the merged view to the browser half over authenticated Web routes
 * under /service-board/api. Nothing here changes how services are started.
 */
import { Board } from './src/board.js'
import { checkRequest } from './src/guard.js'

export const name = 'service-board'
export const inject = ['webServer']

const API_PREFIX = '/service-board/api'
const MAX_BODY_BYTES = 16 * 1024

function boundedInteger(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < min || number > max) return fallback
  return Math.floor(number)
}

/** Resolve optional row config; the defaults match cordis.patch.yml. */
export function resolveConfig(config = {}) {
  const scanIntervalMs = boundedInteger(config.scanIntervalMs, 4000, 1000, 60000)
  const idleScanIntervalMs = Math.max(scanIntervalMs, boundedInteger(config.idleScanIntervalMs, 15000, 2000, 300000))
  const probeTimeoutMs = boundedInteger(config.probeTimeoutMs, 1200, 200, 5000)
  return { scanIntervalMs, idleScanIntervalMs, probeTimeoutMs, allowKill: config.allowKill !== false, allowLog: config.allowLog !== false }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    req.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (bytes === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

async function handleRequest(ctx, board, options, req, res) {
  const trusted = checkRequest(req.headers ?? {}, req.socket?.remoteAddress ?? '')
  if (!trusted.ok) return sendJson(res, 403, { ok: false, error: 'forbidden', reason: trusted.reason })
  const url = new URL(req.url ?? '/', 'http://service-board.local')
  const route = url.pathname.slice(API_PREFIX.length) || '/'
  try {
    if (route === '/snapshot') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('allow', 'GET, HEAD')
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }
      if (url.searchParams.get('fresh') === '1') await board.refresh()
      return sendJson(res, 200, { ...board.snapshot(), capabilities: { kill: options.allowKill, log: options.allowLog } })
    }
    if (route === '/log') {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }
      if (!options.allowLog) return sendJson(res, 403, { ok: false, error: 'log reading is disabled by configuration' })
      let body = {}
      if (req.method === 'POST') {
        try {
          body = await readJsonBody(req)
        } catch (error) {
          return sendJson(res, 400, { ok: false, error: String(error?.message ?? error) })
        }
      }
      const id = typeof body?.id === 'string' ? body.id : url.searchParams.get('id') ?? ''
      if (!id) return sendJson(res, 400, { ok: false, error: 'missing service id' })
      const request = { cursor: body?.cursor ?? url.searchParams.get('cursor'), lines: body?.lines ?? url.searchParams.get('lines') }
      const outcome = await board.readLog(id, request)
      if (!outcome.ok) return sendJson(res, outcome.status, { ok: false, error: outcome.error })
      return sendJson(res, 200, outcome)
    }
    if (route === '/kill') {
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        return sendJson(res, 405, { ok: false, error: 'method not allowed' })
      }
      if (!options.allowKill) return sendJson(res, 403, { ok: false, error: 'stopping jobs is disabled by configuration' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: String(error?.message ?? error) })
      }
      const id = typeof body?.id === 'string' ? body.id : ''
      const service = board.snapshot().services.find(item => item.id === id)
      if (!service) return sendJson(res, 404, { ok: false, error: 'service not found' })
      if (service.kind !== 'job') return sendJson(res, 400, { ok: false, error: 'only background jobs can be stopped here' })
      const jobs = ctx.get('jobs')
      if (!jobs) return sendJson(res, 503, { ok: false, error: 'background job registry is unavailable' })
      // The caller is the job's owner session, exactly as the human kill in
      // the job controller uses it; the registry keeps ownership of the state
      // transition and the completion notice.
      const outcome = jobs.kill(service.jobId, service.sessionId ?? undefined, 'cancelled by the user from the service board')
      void board.refresh()
      return sendJson(res, 200, { ok: true, outcome })
    }
    return sendJson(res, 404, { ok: false, error: 'not found' })
  } catch (error) {
    return sendJson(res, 500, { ok: false, error: String(error?.message ?? error).slice(0, 240) })
  }
}

/**
 * Mount the service board on the Host context.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config - scanning cadence and probe timeout
 */
export function apply(ctx, config = {}) {
  const options = resolveConfig(config)
  const board = new Board({
    getContext: () => ctx,
    scanIntervalMs: options.scanIntervalMs,
    idleScanIntervalMs: options.idleScanIntervalMs,
    probeTimeoutMs: options.probeTimeoutMs,
  })
  ctx.effect(() => {
    const disposeRoutes = ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      // No explicit auth: the Web server's default requires an authenticated peer.
      handler: (req, res) => handleRequest(ctx, board, options, req, res),
    })
    board.start()
    return () => {
      board.stop()
      disposeRoutes()
    }
  }, 'service-board: routes and scanner')
}
