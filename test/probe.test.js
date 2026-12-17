import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { probeEndpoint } from '../src/probe.js'

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}

function close(server) {
  // The non-HTTP fixture half-closes its side; do not let an idle peer socket
  // hold the test process open after the assertions are done.
  server.closeAllConnections?.()
  return new Promise((resolve) => server.close(() => resolve()))
}

test('probeEndpoint reads TCP reachability and the HTTP status from a live loopback server', async () => {
  let requests = 0
  const server = http.createServer((req, res) => {
    requests++
    assert.equal(req.method, 'HEAD')
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end()
  })
  const port = await listen(server)
  try {
    const healthy = await probeEndpoint({ host: '127.0.0.1', port, http: true, timeoutMs: 1000 })
    assert.equal(healthy.tcp, true)
    assert.equal(healthy.httpStatus, 200)
    assert.equal(typeof healthy.latencyMs, 'number')
    assert.equal(requests, 1)

    const tcpOnly = await probeEndpoint({ host: '127.0.0.1', port, http: false, timeoutMs: 1000 })
    assert.equal(tcpOnly.tcp, true)
    assert.equal(tcpOnly.httpStatus, undefined)
    assert.equal(requests, 1, 'a TCP-only probe must not send HTTP bytes')
  } finally {
    await close(server)
  }
  const refused = await probeEndpoint({ host: '127.0.0.1', port, http: true, timeoutMs: 500 })
  assert.equal(refused.tcp, false)
  assert.equal(refused.error, 'ECONNREFUSED')
})

test('probeEndpoint reports an HTTP 5xx as a status, not as a TCP failure', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(503)
    res.end()
  })
  const port = await listen(server)
  try {
    const reading = await probeEndpoint({ host: '127.0.0.1', port, http: true, timeoutMs: 1000 })
    assert.equal(reading.tcp, true)
    assert.equal(reading.httpStatus, 503)
  } finally {
    await close(server)
  }
})

test('a non-HTTP TCP listener is still reachable and is not marked failed by the HTTP probe', async () => {
  const sockets = new Set()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    // A database-like service: accept, send a greeting, never answer HTTP.
    // The client hangs up after reading the greeting, so the server side can
    // observe a reset; this test server ignores that transport detail.
    socket.on('error', () => socket.destroy())
    socket.end('HELLO NON-HTTP\n')
  })
  const port = await listen(server)
  try {
    const reading = await probeEndpoint({ host: '127.0.0.1', port, http: true, timeoutMs: 800 })
    assert.equal(reading.tcp, true)
    assert.equal(typeof reading.checkedAt, 'number')
    assert.ok(reading.httpStatus === undefined || typeof reading.httpStatus === 'number')
  } finally {
    // A plain net.Server has no closeAllConnections: half-closed probe sockets
    // would otherwise keep the fixture open after the assertions finish.
    for (const socket of sockets) socket.destroy()
    await close(server)
  }
})
