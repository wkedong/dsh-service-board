import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkRequest, loopbackAuthority } from '../src/guard.js'

const LOCAL = '127.0.0.1'
const HOST = { host: '127.0.0.1:60761' }

test('loopbackAuthority accepts loopback hosts with and without ports', () => {
  assert.deepEqual(loopbackAuthority('127.0.0.1:60761'), { host: '127.0.0.1', port: '60761' })
  assert.deepEqual(loopbackAuthority('localhost'), { host: 'localhost', port: null })
  assert.deepEqual(loopbackAuthority('http://127.0.0.1:60182'), { host: '127.0.0.1', port: '60182' })
  assert.deepEqual(loopbackAuthority('[::1]:3080'), { host: '::1', port: '3080' })
  assert.equal(loopbackAuthority('evil.example.com:60761'), null)
  assert.equal(loopbackAuthority(''), null)
})

test('a plain same-origin browser request is allowed', () => {
  const verdict = checkRequest({ ...HOST, 'sec-fetch-site': 'same-origin' }, LOCAL)
  assert.deepEqual(verdict, { ok: true })
  assert.equal(checkRequest({ ...HOST, origin: 'http://127.0.0.1:60761' }, '::1').ok, true)
  assert.equal(checkRequest({ ...HOST, 'sec-fetch-site': 'none' }, '::ffff:127.0.0.1').ok, true)
})

test('a request with no browser provenance markers is allowed', () => {
  assert.deepEqual(checkRequest(HOST, LOCAL), { ok: true })
  assert.equal(checkRequest({ ...HOST, origin: 'null' }, LOCAL).ok, true)
})

test('a foreign Host, Origin or Sec-Fetch-Site is refused', () => {
  assert.equal(checkRequest({ ...HOST, host: 'evil.example.com:60761' }, LOCAL).reason, 'host-not-loopback')
  assert.equal(checkRequest({ ...HOST, 'sec-fetch-site': 'cross-site' }, LOCAL).reason, 'sec-fetch-site')
  assert.equal(checkRequest({ ...HOST, origin: 'https://evil.example.com' }, LOCAL).reason, 'origin-not-loopback')
  assert.equal(checkRequest({ ...HOST, origin: 'http://localhost:60761' }, LOCAL).reason, 'origin-host-mismatch')
  assert.equal(checkRequest({ ...HOST, origin: 'http://127.0.0.1:9999' }, LOCAL).reason, 'origin-port-mismatch')
})

test('a non-loopback peer address is refused', () => {
  assert.equal(checkRequest(HOST, '192.168.1.20').reason, 'remote-address-not-loopback')
  assert.equal(checkRequest(HOST, '').reason, 'remote-address-not-loopback')
})
