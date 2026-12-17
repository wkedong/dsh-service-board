import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildSnapshot } from '../src/board.js'

const NOW = 1_700_000_000_000

function makeArgfile(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-argfile-'))
  const file = path.join(dir, 'java-args.txt')
  fs.writeFileSync(file, contents, 'utf8')
  return file
}

function fixture(overrides = {}) {
  return {
    now: NOW, platform: 'win32', hostName: 'test-host',
    jobs: [], terminals: [], webTerminals: [],
    workspaces: [
      { id: 'ws-java', title: 'AIKB', path: 'D:\\work\\java-app', sessionIds: [], headers: [] },
      { id: 'ws-parent', title: 'parent', path: 'D:\\work', sessionIds: [], headers: [] },
    ],
    scan: { at: NOW - 10, ports: [], procs: [], errors: [] },
    probes: new Map(),
    ...overrides,
  }
}

test('an orphaned listener whose @argfile contains a workspace path becomes a workspace process row', () => {
  const argfile = makeArgfile('-cp "D:/work/java-app/target/classes;D:/other/lib.jar" com.example.Main --port 8086')
  const snapshot = buildSnapshot(fixture({
    scan: {
      at: NOW - 10,
      ports: [{ pid: 30392, address: '0.0.0.0', port: 8086, family: 'IPv4' }],
      procs: [{ pid: 30392, ppid: 1, name: 'java.exe', cmd: `"D:\\jdk\\bin\\java.exe" @${argfile}`, start: NOW - 60000 }],
      errors: [],
    },
  }))
  const row = snapshot.services.find(service => service.kind === 'process')
  assert.ok(row, 'expected a workspace process row')
  assert.equal(row.workspaceId, 'ws-java')
  assert.equal(row.sessionId, null)
  assert.equal(row.pid, 30392)
  assert.deepEqual(row.ports.map(port => port.port), [8086])
  assert.equal(row.status, 'probing', 'no probe result yet means checking, not running')
  assert.equal(snapshot.stats.services, 1)
  fs.rmSync(path.dirname(argfile), { recursive: true, force: true })
})

test('a workspace path in the command line itself is matched without an argfile', () => {
  const snapshot = buildSnapshot(fixture({
    scan: {
      at: NOW - 10,
      ports: [{ pid: 500, address: '127.0.0.1', port: 9000, family: 'IPv4' }],
      procs: [{ pid: 500, ppid: 1, name: 'node.exe', cmd: 'node D:\\work\\java-app\\server.js', start: NOW - 30000 }],
      errors: [],
    },
  }))
  const row = snapshot.services.find(service => service.kind === 'process')
  assert.ok(row)
  assert.equal(row.workspaceId, 'ws-java', 'the longest enclosing workspace wins over its parent')
})

test('a listener with no workspace path in its command or argfile stays unclaimed', () => {
  const snapshot = buildSnapshot(fixture({
    scan: {
      at: NOW - 10,
      ports: [{ pid: 300, address: '127.0.0.1', port: 5432, family: 'IPv4' }],
      procs: [{ pid: 300, ppid: 1, name: 'postgres.exe', cmd: 'postgres -D C:\\data', start: NOW - 500000 }],
      errors: [],
    },
  }))
  assert.equal(snapshot.services.some(service => service.kind === 'process'), false)
  assert.equal(snapshot.services.length, 0)
})

test('a path that only matches at a non-boundary is not attributed', () => {
  const snapshot = buildSnapshot(fixture({
    scan: {
      at: NOW - 10,
      ports: [{ pid: 700, address: '127.0.0.1', port: 9100, family: 'IPv4' }],
      // "java-app-extra" is not inside "java-app"; the boundary check rejects it.
      procs: [{ pid: 700, ppid: 1, name: 'node.exe', cmd: 'node D:\\work\\java-app-extra\\index.js', start: NOW - 30000 }],
      errors: [],
    },
  }))
  assert.equal(snapshot.services.some(service => service.kind === 'process' && service.workspaceId === 'ws-java'), false)
})

test('a missing, oversized or binary argfile is skipped without throwing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsb-argfile-bad-'))
  const missing = path.join(dir, 'nope.txt')
  const binary = path.join(dir, 'bin.txt')
  fs.writeFileSync(binary, Buffer.from([0x41, 0x00, 0x42]))
  const snapshot = buildSnapshot(fixture({
    scan: {
      at: NOW - 10,
      ports: [{ pid: 800, address: '127.0.0.1', port: 9200, family: 'IPv4' }],
      procs: [{ pid: 800, ppid: 1, name: 'java.exe', cmd: `java.exe @${missing} @${binary}`, start: NOW - 1000 }],
      errors: [],
    },
  }))
  assert.equal(snapshot.services.some(service => service.kind === 'process'), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a job or terminal claim takes precedence over workspace-path attribution', () => {
  const argfile = makeArgfile('-cp "D:/work/java-app/target/classes" com.example.Main')
  const snapshot = buildSnapshot(fixture({
    jobs: [{ id: 'bash-1', kind: 'bash', label: 'java-app', owner: 's1', status: 'running', startedAt: NOW - 60000, output: { total: 0, earliest: 0 } }],
    scan: {
      at: NOW - 10,
      ports: [{ pid: 30392, address: '0.0.0.0', port: 8086, family: 'IPv4' }],
      procs: [
        { pid: 30390, ppid: 1, name: 'bash.exe', cmd: 'bash -c "java-app"', start: NOW - 61000 },
        { pid: 30392, ppid: 30390, name: 'java.exe', cmd: `java.exe @${argfile}`, start: NOW - 60000 },
      ],
      errors: [],
    },
  }))
  const jobRow = snapshot.services.find(service => service.kind === 'job')
  assert.ok(jobRow, 'the job claim wins')
  assert.equal(snapshot.services.some(service => service.kind === 'process'), false, 'no duplicate workspace-process row')
  fs.rmSync(path.dirname(argfile), { recursive: true, force: true })
})
