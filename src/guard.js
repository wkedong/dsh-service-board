/**
 * Extra trust fence for the board's routes, on top of the Web server's own
 * authentication. The routes are reachable only through the local DSH Web
 * surface; this checks that the request was addressed to a loopback authority
 * and that browser-supplied provenance agrees with it, so a cross-site page or
 * a rebound hostname cannot drive /kill or /log even with a valid cookie.
 *
 * A missing marker is not suspicious: a same-origin GET carries neither
 * `sec-fetch-site` nor `Origin` in most browsers. A marker that disagrees is.
 */

/** Loopback authority from a `Host` or `Origin` value, or null. */
export function loopbackAuthority(value) {
  if (typeof value !== 'string' || value === '') return null
  const match = /^(?:https?:\/\/)?(\[[^\]]+\]|[^/?#:]+)(?::(\d+))?/i.exec(value.trim())
  if (!match) return null
  const host = (match[1] ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || /^127\./.test(host)
  return isLoopback ? { host, port: match[2] ?? null } : null
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/**
 * @param {object} headers - Node request headers (lower-cased keys)
 * @param {string} remoteAddress - `req.socket.remoteAddress`
 * @returns {{ ok: boolean, reason?: string }} a refusal reason for logging
 */
export function checkRequest(headers = {}, remoteAddress = '') {
  const host = loopbackAuthority(headers.host)
  if (host === null) return { ok: false, reason: 'host-not-loopback' }
  const site = headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
    return { ok: false, reason: 'sec-fetch-site' }
  }
  const origin = headers.origin
  if (typeof origin === 'string' && origin !== 'null' && origin !== '') {
    const authority = loopbackAuthority(origin)
    if (authority === null) return { ok: false, reason: 'origin-not-loopback' }
    if (authority.host !== host.host) return { ok: false, reason: 'origin-host-mismatch' }
    if (authority.port !== null && host.port !== null && authority.port !== host.port) {
      return { ok: false, reason: 'origin-port-mismatch' }
    }
  }
  if (!isLoopbackAddress(remoteAddress)) return { ok: false, reason: 'remote-address-not-loopback' }
  return { ok: true }
}
