/**
 * Loopback health probes for a listening service port.
 *
 * TCP reachability is checked for every discovered port. An HTTP HEAD request
 * follows only for ports whose owning process looks like an HTTP server or
 * whose number is a common web port: probing an arbitrary TCP protocol with
 * HTTP bytes would be noise at best. No response body is read or retained.
 */
import net from 'node:net'
import http from 'node:http'

/** TCP connect only. Resolves `{ tcp: false }` when the port refuses or times out. */
export function probeTcp(host, port, timeoutMs = 1200) {
  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    const socket = net.connect({ host, port })
    const finish = (value) => {
      if (settled) return
      settled = true
      socket.removeAllListeners()
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(Math.max(100, timeoutMs))
    socket.once('connect', () => finish({ tcp: true, latencyMs: Date.now() - started }))
    socket.once('timeout', () => finish({ tcp: false, error: 'timeout' }))
    socket.once('error', (error) => finish({ tcp: false, error: error.code || String(error.message || error) }))
  })
}

/** One HTTP HEAD request. Any HTTP status counts as an answer; errors leave `status` unset. */
export function probeHttp(host, port, timeoutMs = 1200, path = '/') {
  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const request = http.request({
      host,
      port,
      path,
      method: 'HEAD',
      timeout: Math.max(100, timeoutMs),
      // No pooled keep-alive socket: one probe is one short-lived request, and
      // a peer that answers with something other than HTTP cannot pin it open.
      agent: false,
      headers: { connection: 'close', 'user-agent': 'dsh-service-board/0.1' },
    }, (response) => {
      // A non-HTTP peer may send garbage or reset the socket while this stream
      // is open; that is not a failed probe, only the absence of an HTTP status.
      response.on('error', () => finish({ status: undefined, error: 'invalid HTTP response' }))
      response.resume()
      finish({ status: response.statusCode ?? 0, latencyMs: Date.now() - started })
    })
    request.once('timeout', () => {
      request.destroy(new Error('timeout'))
    })
    request.once('error', (error) => finish({ status: undefined, error: error.code || String(error.message || error) }))
    request.end()
  })
}

/**
 * Probe one endpoint.
 * @param {{ host: string, port: number, http?: boolean, timeoutMs?: number }} target
 */
export async function probeEndpoint({ host, port, http: allowHttp = false, timeoutMs = 1200 }) {
  const checkedAt = Date.now()
  const tcp = await probeTcp(host, port, timeoutMs)
  if (!tcp.tcp) return { tcp: false, error: tcp.error, checkedAt }
  if (!allowHttp) return { tcp: true, latencyMs: tcp.latencyMs, checkedAt }
  const httpResult = await probeHttp(host, port, timeoutMs)
  return {
    tcp: true,
    latencyMs: tcp.latencyMs,
    httpStatus: httpResult.status,
    checkedAt,
  }
}
