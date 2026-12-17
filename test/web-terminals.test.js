import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Board, buildSnapshot } from '../src/board.js'
import { collectWebTerminals } from '../src/web-terminals.js'

const NOW = 1_700_000_000_000

function fakeTerminal(info, pid) {
  return {
    info,
    get pid() {
      return pid
    },
  }
}

// Windows ConPTY: the handle freezes node-pty's pre-connect pid (0); the live
// terminal object resolves the real pid once the output pipe has connected.
function fakeConptyTerminal(info, handlePid) {
  return {
    info,
    get pid() {
      return 0
    },
    handle: { terminal: { _pid: handlePid, _agent: { _innerPid: handlePid } } },
  }
}

test('collectWebTerminals reads running terminals with a pid and guards every shape change', () => {
  const controller = {
    owners: new Map([
      ['s1', {
        terminals: new Map([
          ['web-1', fakeTerminal({
            id: 'web-1', title: ' 终端 1 ', state: 'running', shell: { name: 'pwsh', path: 'pwsh.exe' },
            cwd: 'D:\\work\\a', control: 'user', origin: 'user',
          }, 700)],
          ['web-7', fakeConptyTerminal({
            id: 'web-7', title: 'cmd 终端', state: 'running', shell: { name: 'cmd' }, origin: 'user', control: 'user',
          }, 730)],
        ]),
      }],
      ['s2', {
        terminals: new Map([
          ['web-2', fakeTerminal({ id: 'web-2', title: '', state: 'running', shell: { name: 'bash' }, control: 'agent', origin: 'agent' }, 710)],
          ['web-3', fakeTerminal({ id: 'web-3', title: '旧终端', state: 'exited', shell: { name: 'bash' } }, 711)],
          ['web-4', { get info() { throw new Error('terminal closed') }, pid: 712 }],
          ['web-5', { info: { id: 'web-5', title: '坏 PID', state: 'running', shell: { name: 'bash' } }, get pid() { throw new Error('gone') } }],
          ['web-6', fakeTerminal({ id: 'web-6', title: '无 PID', state: 'running', shell: { name: 'bash' } }, 0)],
        ]),
      }],
      ['s3', { terminals: 'not a map' }],
    ]),
  }
  const { terminals, errors } = collectWebTerminals(controller)
  assert.deepEqual(errors, [])
  assert.deepEqual(terminals, [
    {
      owner: 's1', sessionId: 'web-1', name: '终端 1', type: 'pwsh', pid: 700,
      status: { kind: 'running' }, control: 'user', origin: 'user', cwd: 'D:\\work\\a',
    },
    {
      owner: 's1', sessionId: 'web-7', name: 'cmd 终端', type: 'cmd', pid: 730,
      status: { kind: 'running' }, control: 'user', origin: 'user', cwd: undefined,
    },
    {
      owner: 's2', sessionId: 'web-2', name: 'bash', type: 'bash', pid: 710,
      status: { kind: 'running' }, control: 'agent', origin: 'agent', cwd: undefined,
    },
  ])

  assert.deepEqual(collectWebTerminals(undefined), { terminals: [], errors: [] })
  assert.deepEqual(collectWebTerminals(null), { terminals: [], errors: [] })
  const reshaped = collectWebTerminals({ owners: new Map() })
  assert.equal(reshaped.terminals.length, 0)
  assert.equal(reshaped.errors.length, 0)
  const broken = collectWebTerminals({ owners: {} })
  assert.equal(broken.terminals.length, 0)
  assert.equal(broken.errors.length, 1)
  assert.match(broken.errors[0], /右侧栏终端/)
})

function sidebarFixture() {
  const procs = [
    { pid: 50, ppid: 1, name: 'DeepSeek Harness.exe', cmd: 'DeepSeek Harness.exe', start: NOW - 600000 },
    { pid: 700, ppid: 50, name: 'pwsh.exe', cmd: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', start: NOW - 60000 },
    { pid: 701, ppid: 700, name: 'node.exe', cmd: 'node C:\\proj\\node_modules\\vite\\bin\\vite.js --port 7000', start: NOW - 50000 },
    { pid: 720, ppid: 50, name: 'bash.exe', cmd: 'bash.exe', start: NOW - 40000 },
    { pid: 721, ppid: 720, name: 'python.exe', cmd: 'python -m http.server 8100', start: NOW - 39000 },
    // A decoy listener outside every terminal tree.
    { pid: 800, ppid: 1, name: 'postgres.exe', cmd: 'postgres -D C:\\data', start: NOW - 800000 },
  ]
  const ports = [
    { pid: 701, address: '127.0.0.1', port: 7000, family: 'IPv4' },
    { pid: 721, address: '0.0.0.0', port: 8100, family: 'IPv4' },
    { pid: 800, address: '127.0.0.1', port: 5432, family: 'IPv4' },
  ]
  return {
    now: NOW, platform: 'win32', hostName: 'test-host',
    jobs: [], terminals: [],
    webTerminals: [
      {
        owner: 's-guest', sessionId: 'web-1', name: '终端 1', type: 'pwsh', pid: 700,
        status: { kind: 'running' }, control: 'user', origin: 'user',
        // Different casing and a trailing separator: Windows paths match case-insensitively.
        cwd: 'd:\\WORK\\a\\PACKAGES\\web\\',
      },
      {
        owner: 's3', sessionId: 'web-2', name: '终端 2', type: 'bash', pid: 720,
        status: { kind: 'running' }, control: 'agent', origin: 'agent',
      },
    ],
    workspaces: [
      { id: 'ws-a', title: '项目 A', path: 'D:\\work\\a', sessionIds: ['s1'], headers: [] },
      { id: 'ws-b', title: '项目 B', path: 'D:\\work\\b', sessionIds: ['s3'], headers: [] },
      { id: 'ws-c', title: '前端子包', path: 'D:\\work\\a\\packages\\web', sessionIds: [], headers: [] },
    ],
    scan: { at: NOW - 20, ports, procs, errors: [] },
    probes: new Map([['127.0.0.1|7000', { tcp: true, latencyMs: 7, httpStatus: 200, checkedAt: NOW - 10 }]]),
  }
}

test('services in right-sidebar terminals are attributed by the terminal pid and grouped by session or cwd', () => {
  const snapshot = buildSnapshot(sidebarFixture())
  assert.equal(snapshot.services.length, 2)

  const guest = snapshot.services.find(service => service.id === 'terminal:web:s-guest:web-1')
  assert.ok(guest)
  assert.equal(guest.kind, 'terminal')
  assert.equal(guest.terminalChannel, 'sidebar')
  assert.equal(guest.terminalOrigin, 'user')
  assert.equal(guest.terminalControl, 'user')
  assert.equal(guest.terminalName, '终端 1')
  assert.equal(guest.type, undefined)
  assert.equal(guest.name, 'node vite.js')
  assert.equal(guest.pid, 700)
  assert.equal(guest.sessionId, 's-guest')
  assert.equal(guest.status, 'running')
  // The longest enclosing workspace path wins over its parent directory.
  assert.equal(guest.workspaceId, 'ws-c')
  assert.deepEqual(guest.ports.map(port => port.port), [7000])
  assert.equal(guest.ports[0].pid, 701)
  assert.equal(guest.ports[0].tcp, true)
  assert.equal(guest.ports[0].httpStatus, 200)
  assert.equal(guest.ports[0].url, 'http://127.0.0.1:7000')

  const agentOpened = snapshot.services.find(service => service.id === 'terminal:web:s3:web-2')
  assert.ok(agentOpened)
  assert.equal(agentOpened.terminalChannel, 'sidebar')
  assert.equal(agentOpened.terminalOrigin, 'agent')
  assert.equal(agentOpened.terminalControl, 'agent')
  assert.equal(agentOpened.name, 'python http.server')
  // Session s3 is accounted to ws-b, so the workspace mapping wins over path lookup.
  assert.equal(agentOpened.workspaceId, 'ws-b')
  // No probe result yet: neutral "checking", not healthy and no guessed http link.
  assert.equal(agentOpened.status, 'probing')
  assert.deepEqual(agentOpened.ports.map(port => port.port), [8100])
  assert.equal(agentOpened.ports[0].tcp, null)
  assert.equal(agentOpened.ports[0].url, null)

  // The unrelated postgres listener is not claimed by any terminal.
  assert.equal(snapshot.services.some(service => service.ports.some(port => port.port === 5432)), false)

  assert.equal(snapshot.stats.running, 1)
  assert.equal(snapshot.stats.probing, 1)
  assert.equal(snapshot.stats.orphan, 0)
  assert.deepEqual(snapshot.probeTargets.map(target => target.port).sort((a, b) => a - b), [7000, 8100])
})

test('cwd fallback is case-sensitive on non-Windows platforms and requires a directory boundary', () => {
  const base = sidebarFixture()
  const linux = {
    ...base,
    platform: 'linux',
    webTerminals: [{
      ...base.webTerminals[0],
      cwd: '/srv/app-other',
    }, base.webTerminals[1]],
    workspaces: [
      { id: 'ws-app', title: 'app', path: '/srv/app', sessionIds: [], headers: [] },
      { id: 'ws-b', title: 'B', path: '/srv/other', sessionIds: ['s3'], headers: [] },
    ],
  }
  const snapshot = buildSnapshot(linux)
  const guest = snapshot.services.find(service => service.id === 'terminal:web:s-guest:web-1')
  // "/srv/app-other" is not inside "/srv/app": no false prefix match.
  assert.equal(guest.workspaceId, null)
  linux.webTerminals[0].cwd = '/srv/app/packages/web'
  const nested = buildSnapshot(linux)
  assert.equal(nested.services.find(service => service.id === 'terminal:web:s-guest:web-1').workspaceId, 'ws-app')
})

test('Board.collectInputs merges right-sidebar terminals and surfaces a diagnostic when the terminal table is reshaped', async () => {
  const terminal = fakeTerminal({
    id: 'web-1', title: '终端 1', state: 'running', shell: { name: 'bash' },
    cwd: 'C:\\w', control: 'user', origin: 'user',
  }, 700)
  const controller = { owners: new Map([['s1', { terminals: new Map([['web-1', terminal]]) }]]) }
  const services = {
    agents: { list: () => [{ id: 's1' }] },
    terminalController: controller,
    workspaceRegistry: { list: () => [{ id: 'ws1', title: 'W', path: 'C:\\w', sessionIds: ['s1'], getSessionHeaders: () => [] }] },
  }
  const scanner = { async scan() { return { portsOk: true, procsOk: true, ports: [], procs: [], errors: [] } } }
  const board = new Board({ getContext: () => ({ get: name => services[name] }), scanner, probe: async () => ({ tcp: true, checkedAt: 1 }), now: () => 1000 })
  board.stopped = false
  await board.refresh()
  const inputs = board.collectInputs()
  assert.equal(inputs.webTerminals.length, 1)
  assert.equal(inputs.webTerminals[0].pid, 700)
  assert.equal(inputs.webTerminals[0].sessionId, 'web-1')
  assert.deepEqual(inputs.terminals, [])
  const snapshot = board.snapshot()
  assert.deepEqual(snapshot.scan.errors, [])

  const broken = new Board({
    getContext: () => ({ get: name => name === 'terminalController' ? {} : undefined }),
    scanner, probe: async () => ({ tcp: true, checkedAt: 1 }), now: () => 1000,
  })
  broken.stopped = false
  await broken.refresh()
  const withWarning = broken.snapshot()
  assert.equal(withWarning.services.length, 0)
  assert.equal(withWarning.scan.errors.some(message => message.includes('右侧栏终端')), true)
})
