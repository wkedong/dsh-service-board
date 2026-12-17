import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildJobLog, buildTerminalLog, LOG_CAP_BYTES } from '../src/logs.js'
import { Board, buildSnapshot } from '../src/board.js'

const NOW = 1_700_000_000_000

test('buildJobLog flattens ring chunks, keeps the tail inside the cap and marks loss', () => {
  const read = {
    chunks: [
      { at: 0, text: 'line-1\nline-2\n' },
      { at: 12, text: '[gap]' },
      { at: 17, gapBefore: true, text: 'line-3\n' },
    ],
    next: 24,
    lossy: true,
  }
  const page = buildJobLog(read, 1024)
  assert.match(page.text, /line-1/)
  assert.match(page.text, /此处之前的输出已超出保留范围/)
  assert.match(page.text, /line-3/)
  assert.equal(page.cursor, 24)
  assert.equal(page.lossy, true)
  assert.equal(page.truncated, false)

  const small = buildJobLog({ chunks: [{ at: 0, text: 'abcdef\nghijkl\n' }], next: 14, lossy: false }, 8)
  assert.equal(Buffer.byteLength(small.text.split('\n').slice(1).join(''), 'utf8') <= 8, true)
  assert.equal(small.truncated, true)
  assert.match(small.text, /^…\[/)

  const empty = buildJobLog(undefined)
  assert.deepEqual({ text: empty.text, cursor: empty.cursor, lossy: empty.lossy }, { text: '', cursor: 0, lossy: false })
})

test('buildTerminalLog passes the rendered screen page through', () => {
  const page = buildTerminalLog({ text: 'a\nb\nc', totalLines: 3, lineBegin: 0, lineEnd: 3, truncated: false })
  assert.deepEqual(page, { text: 'a\nb\nc', totalLines: 3, lineBegin: 0, lineEnd: 3, truncated: false })
  const broken = buildTerminalLog(null)
  assert.equal(broken.text, '')
  assert.equal(broken.truncated, false)
})

function jobFixture() {
  return {
    now: NOW, platform: 'win32', hostName: 'test-host',
    jobs: [{ id: 'bash-1', kind: 'bash', label: 'vite --port 3000', owner: 's1', status: 'running', startedAt: NOW - 1000, output: { total: 10, earliest: 0 } }],
    terminals: [], webTerminals: [], workspaces: [{ id: 'ws1', title: 'W', path: 'C:\\w', sessionIds: ['s1'], headers: [] }],
    scan: { at: NOW - 10, ports: [], procs: [], errors: [] },
    probes: new Map(),
  }
}

test('Board.readLog reads a job output ring without touching the model cursor', async () => {
  const reads = []
  const services = {
    jobs: {
      list() { return [{ id: 'bash-1', kind: 'bash', label: 'vite --port 3000', owner: 's1', status: 'running', startedAt: NOW - 1000, output: { total: 10, earliest: 0 } }] },
      readAt(id, from, caller) { reads.push([id, from, caller]); return { chunks: [{ at: 0, text: 'hello log\n' }], next: 10, lossy: false } },
    },
  }
  const board = new Board({ getContext: () => ({ get: name => services[name] }), scanner: { async scan() { return { portsOk: false, procsOk: false, ports: [], procs: [], errors: [] } } }, probe: async () => ({ tcp: true, checkedAt: 1 }), now: () => NOW })
  board.stopped = false
  const missing = await board.readLog('job:nope', {})
  assert.equal(missing.ok, false)
  assert.equal(missing.status, 404)
  const outcome = await board.readLog('job:bash-1', { cursor: 5 })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.kind, 'job')
  assert.match(outcome.text, /hello log/)
  assert.equal(outcome.cursor, 10)
  assert.deepEqual(reads, [['bash-1', 5, 's1']])
  const refused = await board.readLog('job:bash-1', { cursor: -3 })
  assert.deepEqual(reads[reads.length - 1], ['bash-1', 0, 's1'])
  assert.equal(refused.ok, true)
})

test('Board.readLog reads the right-sidebar terminal screen and an Agent terminal scrollback', async () => {
  const snapshot = buildSnapshot({
    ...jobFixture(),
    webTerminals: [{ owner: 's2', sessionId: 'web-1', name: '终端', type: 'cmd', pid: 900, status: { kind: 'running' }, control: 'user', origin: 'user' }],
  })
  assert.equal(snapshot.services.some(service => service.id.includes('terminal:web:s2:web-1')), false, 'no port means no row')
  const withPort = buildSnapshot({
    ...jobFixture(),
    jobs: [],
    webTerminals: [{ owner: 's2', sessionId: 'web-1', name: '终端', type: 'cmd', pid: 900, status: { kind: 'running' }, control: 'user', origin: 'user' }],
    scan: {
      at: NOW - 10,
      ports: [{ pid: 901, address: '127.0.0.1', port: 7000, family: 'IPv4' }],
      procs: [
        { pid: 900, ppid: 1, name: 'cmd.exe', cmd: 'cmd.exe', start: NOW - 60000 },
        { pid: 901, ppid: 900, name: 'node.exe', cmd: 'node server.js', start: NOW - 50000 },
      ],
      errors: [],
    },
  })
  const sidebarRow = withPort.services.find(service => service.id === 'terminal:web:s2:web-1')
  assert.ok(sidebarRow)
  const screens = []
  const services = {
    terminalController: { async readScreen(agent, id, request) { screens.push([agent, id, request]); return { text: 'screen text', totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false } } },
  }
  const board = new Board({ getContext: () => ({ get: name => services[name] }), scanner: { async scan() { return { portsOk: true, procsOk: true, ports: [{ pid: 901, address: '127.0.0.1', port: 7000, family: 'IPv4' }], procs: [{ pid: 900, ppid: 1, name: 'cmd.exe', cmd: 'cmd.exe', start: NOW - 60000 }, { pid: 901, ppid: 900, name: 'node.exe', cmd: 'node server.js', start: NOW - 50000 }], errors: [] } } }, probe: async () => ({ tcp: true, checkedAt: 1 }), now: () => NOW })
  board.stopped = false
  await board.refresh()
  // readLog resolves the row from the live snapshot, which collects the
  // controller through collectInputs rather than the standalone fixture.
  services.terminalController = {
    owners: new Map([['s2', { terminals: new Map([['web-1', { info: { id: 'web-1', title: '终端', state: 'running', shell: { name: 'cmd' }, control: 'user', origin: 'user' }, pid: 900 }]]) }]]),
    async readScreen(agent, id, request) { screens.push([agent, id, request]); return { text: 'screen text', totalLines: 1, lineBegin: 0, lineEnd: 1, truncated: false } },
  }
  const outcome = await board.readLog(sidebarRow.id, { cursor: 10, lines: 5000 })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.kind, 'terminal')
  assert.equal(outcome.text, 'screen text')
  assert.equal(outcome.totalLines, 1)
  assert.deepEqual(screens, [[{ id: 's2' }, 'web-1', { offset: 10, count: 1000, maxBytes: LOG_CAP_BYTES }]])

  const agentRow = buildSnapshot({
    ...jobFixture(),
    jobs: [],
    terminals: [{ owner: 's1', sessionId: 'pty-3', name: 'dev', type: 'pty-bash', pid: 800, status: { kind: 'running' }, control: 'user' }],
    scan: {
      ...jobFixture().scan,
      ports: [{ pid: 801, address: '127.0.0.1', port: 7001, family: 'IPv4' }],
      procs: [
        { pid: 800, ppid: 1, name: 'bash.exe', cmd: 'bash.exe', start: NOW - 60000 },
        { pid: 801, ppid: 800, name: 'node.exe', cmd: 'node app.js', start: NOW - 50000 },
      ],
    },
  }).services.find(service => service.id === 'terminal:s1:pty-3')
  assert.ok(agentRow)
  const reads = []
  // A second board whose scan sees the Agent-terminal scene, so the snapshot
  // carries the terminal:s1:pty-3 row the log read resolves against.
  services.terminals = { list: () => [{ sessionId: 'pty-3', name: 'dev', type: 'pty-bash', pid: 800, status: { kind: 'running' }, control: 'user' }], read(agent, id, request) { reads.push([agent?.id, id, request]); return { text: 'agent scrollback', totalLines: 9, lineBegin: 0, lineEnd: 9, truncated: false } } }
  services.agents = { list: () => [{ id: 's1' }] }
  const agentBoard = new Board({ getContext: () => ({ get: name => services[name] }), scanner: { async scan() { return { portsOk: true, procsOk: true, ports: [{ pid: 801, address: '127.0.0.1', port: 7001, family: 'IPv4' }], procs: [{ pid: 800, ppid: 1, name: 'bash.exe', cmd: 'bash.exe', start: NOW - 60000 }, { pid: 801, ppid: 800, name: 'node.exe', cmd: 'node app.js', start: NOW - 50000 }], errors: [] } } }, probe: async () => ({ tcp: true, checkedAt: 1 }), now: () => NOW })
  agentBoard.stopped = false
  await agentBoard.refresh()
  const agentOutcome = await agentBoard.readLog(agentRow.id, {})
  assert.equal(agentOutcome.ok, true)
  assert.equal(agentOutcome.text, 'agent scrollback')
  assert.deepEqual(reads, [['s1', 'pty-3', { offset: 0, count: 400 }]])

  services.agents = { list: () => [] }
  agentBoard.collectInputs()
  const stale = await agentBoard.readLogResolved(agentRow, {})
  assert.equal(stale.ok, false)
  assert.equal(stale.status, 410)
})
