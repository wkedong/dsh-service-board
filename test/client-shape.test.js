import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// Static shape checks for the browser half. The client is a single module
// loaded through window.__ModuleLoader__, so it has no importable surface for
// a DOM test harness; these assertions guard the interaction invariants that
// are easy to lose during an edit.
const root = path.resolve(import.meta.dirname, '..')
const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
const host = fs.readFileSync(path.join(root, 'index.js'), 'utf8')

test('no native modal steals keyboard focus from the composer', () => {
  assert.equal(/window\.confirm|window\.alert/.test(client), false)
  assert.match(client, /className: 'dsb-confirm'/)
  assert.match(client, /setPendingStop\(null\)/)
  assert.match(client, /askStop/)
  assert.match(client, /confirmStop/)
})

test('the log band refreshes on its own cadence and stays scrolled to the tail', () => {
  assert.match(client, /\}, 4000\)/)
  assert.match(client, /document\.hidden\) return/)
  assert.match(client, /dsbStick/)
  assert.match(client, /dsb-logline-err/)
  assert.match(client, /dsb-logline-warn/)
  assert.match(client, /自动刷新/)
  assert.match(client, /dsb-log-full/)
})

test('Escape backs out one level and the route guard is installed', () => {
  assert.match(client, /event\.key !== 'Escape'/)
  assert.match(client, /setLogFull\(new Set\(\)\)/)
  assert.match(host, /checkRequest\(req\.headers/)
})
