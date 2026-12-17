import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Board, buildSnapshot } from '../src/board.js'

const NOW = 1_700_000_000_000

function fixture() {
  const procs = [
    { pid: 50, ppid: 1, name: 'DeepSeek Harness.exe', cmd: 'DeepSeek Harness.exe', start: NOW - 600000 },
    { pid: 100, ppid: 50, name: 'bash.exe', cmd: '"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"', start: NOW - 30000 },
    { pid: 101, ppid: 100, name: 'node.exe', cmd: 'node C:\\proj\\node_modules\\vite\\bin\\vite.js --port 5173 --strictPort', start: NOW - 29500 },
    { pid: 102, ppid: 101, name: 'node.exe', cmd: 'node C:\\proj\\node_modules\\vite\\bin\\vite.js --port 5173 --strictPort', start: NOW - 29000 },
    { pid: 200, ppid: 50, name: 'pwsh.exe', cmd: 'pwsh -NoLogo', start: NOW - 120000 },
    { pid: 201, ppid: 200, name: 'python.exe', cmd: 'python -m http.server 8000', start: NOW - 20000 },
    { pid: 300, ppid: 1, name: 'postgres.exe', cmd: 'postgres -D C:\\data', start: NOW - 500000 },
    { pid: 400, ppid: 50, name: 'bash.exe', cmd: 'bash.exe -c "node orphan.js"', start: NOW - 44000 },
    { pid: 401, ppid: 400, name: 'node.exe', cmd: 'node orphan.js --inspect', start: NOW - 43000 },
    // An old shell carrying the same words as the running job: before the job started.
    { pid: 500, ppid: 50, name: 'bash.exe', cmd: 'bash.exe -c "npm run dev"', start: NOW - 100000 },
  ]
  const ports = [
    { pid: 102, address: '127.0.0.1', port: 5173, family: 'IPv4' },
    { pid: 102, address: '::1', port: 5173, family: 'IPv6' },
    { pid: 101, address: '127.0.0.1', port: 24678, family: 'IPv4' },
    { pid: 201, address: '0.0.0.0', port: 8000, family: 'IPv4' },
    { pid: 300, address: '127.0.0.1', port: 5432, family: 'IPv4' },
    { pid: 401, address: '127.0.0.1', port: 9001, family: 'IPv4' },
    { pid: 500, address: '127.0.0.1', port: 3000, family: 'IPv4' },
  ]
  const jobs = [
    { id: 'bash-j1', kind: 'bash', label: 'npm run dev', owner: 's1', status: 'running', startedAt: NOW - 31000 },
    { id: 'bash-j2', kind: 'bash', label: 'python -m http.server 8000', owner: 's2', status: 'running', startedAt: NOW - 20500 },
    { id: 'bash-j3', kind: 'bash', label: 'npm run build', owner: 's3', status: 'completed', startedAt: NOW - 90000, finishedAt: NOW - 60000, exitCode: 0 },
    { id: 'pty-x', kind: 'pty-send', label: 'term-1: npm run dev', owner: 's1', status: 'running', startedAt: NOW - 1000 },
    { id: 'bash-j5', kind: 'bash', label: 'node orphan.js', owner: 's1', status: 'completed', startedAt: NOW - 45000, finishedAt: NOW - 35000, exitCode: 0 },
    { id: 'bash-j6', kind: 'bash', label: 'shared worker', status: 'running', startedAt: NOW - 1000 },
    { id: 'bash-j7', kind: 'bash', label: 'sleep 1', owner: 's3-child', status: 'completed', startedAt: NOW - 80000, finishedAt: NOW - 79000, exitCode: 0 },
  ]
  const workspaces = [
    {
      id: 'ws-a', title: '项目 A', path: 'D:\\work\\a', sessionIds: ['s1', 's2'],
      headers: [{ id: 's1' }, { id: 's2' }],
    },
    {
      id: 'ws-b', title: '项目 B', path: 'D:\\work\\b', sessionIds: ['s3'],
      headers: [{ id: 's3' }, { id: 's3-child', parentSession: 's3' }],
    },
  ]
  const terminals = [
    { owner: 's2', sessionId: 'term-1', name: 'bash 终端', type: 'bash', pid: 200, status: { kind: 'running' }, control: 'agent' },
  ]
  const probes = new Map([
    ['127.0.0.1|5173', { tcp: true, latencyMs: 12, httpStatus: 200, checkedAt: NOW - 100 }],
    ['127.0.0.1|8000', { tcp: true, latencyMs: 3, httpStatus: 404, checkedAt: NOW - 100 }],
    ['127.0.0.1|9001', { tcp: true, latencyMs: 5, checkedAt: NOW - 100 }],
  ])
  return { jobs, terminals, workspaces, scan: { at: NOW - 50, ports, procs, errors: [] }, probes, now: NOW, hostName: 'test-host', platform: 'win32' }
}

function byId(snapshot, id) {
  const row = snapshot.services.find(service => service.id === id)
  assert.ok(row, `missing service ${id}`)
  return row
}

test('buildSnapshot groups services by workspace and attributes ports through the process tree', () => {
  const snapshot = buildSnapshot(fixture())
  assert.equal(snapshot.hostName, 'test-host')
  assert.equal(snapshot.services.length, 7)

  const vite = byId(snapshot, 'job:bash-j1')
  assert.equal(vite.name, 'npm run dev')
  assert.equal(vite.status, 'running')
  assert.equal(vite.workspaceId, 'ws-a')
  assert.equal(vite.sessionId, 's1')
  assert.deepEqual(vite.ports.map(port => port.port), [5173, 24678])
  assert.equal(vite.pid, 102)
  const vitePort = vite.ports[0]
  assert.deepEqual(vitePort.addresses, ['127.0.0.1', '::1'])
  assert.equal(vitePort.url, 'http://127.0.0.1:5173')
  assert.equal(vitePort.tcp, true)
  assert.equal(vitePort.httpStatus, 200)
  assert.equal(vitePort.latencyMs, 12)
  assert.equal(vite.ports[1].tcp, null)
  // An unprobed port has no confirmed protocol yet, so it gets no clickable link.
  assert.equal(vite.ports[1].url, null)

  const terminal = byId(snapshot, 'terminal:s2:term-1')
  assert.equal(terminal.kind, 'terminal')
  assert.equal(terminal.workspaceId, 'ws-a')
  // Named after the listening program; the shell's title stays in terminalName.
  assert.equal(terminal.name, 'python http.server')
  assert.equal(terminal.terminalName, 'bash 终端')
  assert.equal(terminal.terminalChannel, 'agent-terminal')
  assert.equal(terminal.terminalOrigin, null)
  assert.deepEqual(terminal.ports.map(port => port.port), [8000])
  assert.equal(terminal.ports[0].url, 'http://127.0.0.1:8000')
  assert.equal(terminal.ports[0].httpStatus, 404)
  assert.equal(terminal.status, 'running')

  // A terminal claims its process tree before job label matching sees it.
  const serverJob = byId(snapshot, 'job:bash-j2')
  assert.deepEqual(serverJob.ports, [])
  assert.equal(serverJob.status, 'running')
  assert.equal(serverJob.workspaceId, 'ws-a')

  const build = byId(snapshot, 'job:bash-j3')
  assert.equal(build.status, 'completed')
  assert.equal(build.workspaceId, 'ws-b')
  assert.deepEqual(build.ports, [])

  const orphan = byId(snapshot, 'job:bash-j5')
  assert.equal(orphan.status, 'orphan')
  assert.equal(orphan.workspaceId, 'ws-a')
  assert.deepEqual(orphan.ports.map(port => port.port), [9001])
  // TCP answered but no HTTP status was observed: still no guessed http:// link.
  assert.equal(orphan.ports[0].url, null)

  const unowned = byId(snapshot, 'job:bash-j6')
  assert.equal(unowned.workspaceId, null)
  assert.equal(unowned.sessionId, null)

  // A sub-session inherits its parent's workspace.
  assert.equal(byId(snapshot, 'job:bash-j7').workspaceId, 'ws-b')

  // pty-send jobs are terminal inputs, not services.
  assert.equal(snapshot.services.some(service => service.id === 'job:pty-x'), false)

  // Ports belonging to unrelated processes, or to a decoy shell older than the job, are not claimed.
  const claimedPorts = snapshot.services.flatMap(service => service.ports.map(port => port.port)).sort((a, b) => a - b)
  assert.deepEqual(claimedPorts, [5173, 8000, 9001, 24678])

  assert.deepEqual(snapshot.stats, {
    services: 3, running: 2, stopping: 0, probing: 0, degraded: 0, unreachable: 0, orphan: 1, stopped: 0, tasks: 2,
  })
})

test('a live service whose ports have no probe result yet is checking, not running or unhealthy', () => {
  const base = fixture()
  const snapshot = buildSnapshot({ ...base, probes: new Map() })
  const vite = byId(snapshot, 'job:bash-j1')
  assert.equal(vite.status, 'probing')
  assert.equal(vite.ports[0].tcp, null)
  assert.equal(vite.ports[0].url, null)
  // Completed jobs with a listening descendant stay orphaned regardless of probes.
  assert.equal(byId(snapshot, 'job:bash-j5').status, 'orphan')
  assert.equal(snapshot.stats.running, 0)
  assert.equal(snapshot.stats.probing, 2)
  assert.equal(snapshot.stats.orphan, 1)
  assert.equal(snapshot.stats.degraded + snapshot.stats.unreachable, 0)

  // One answered port is enough evidence of health while the other is still waiting.
  const oneAnswered = new Map([['127.0.0.1|5173', { tcp: true, latencyMs: 9, httpStatus: 200, checkedAt: NOW }]])
  assert.equal(byId(buildSnapshot({ ...base, probes: oneAnswered }), 'job:bash-j1').status, 'running')

  // A probe that says 5xx while another port is still unprobed is already a real warning.
  const erroring = new Map([['127.0.0.1|5173', { tcp: true, latencyMs: 9, httpStatus: 503, checkedAt: NOW }]])
  assert.equal(byId(buildSnapshot({ ...base, probes: erroring }), 'job:bash-j1').status, 'degraded')
})

test('buildSnapshot returns probe targets only for claimed ports and marks obvious HTTP listeners', () => {
  const snapshot = buildSnapshot(fixture())
  const targets = new Map(snapshot.probeTargets.map(target => [target.key, target]))
  assert.deepEqual([...targets.keys()].sort(), ['127.0.0.1|24678', '127.0.0.1|5173', '127.0.0.1|8000', '127.0.0.1|9001'])
  assert.equal(targets.get('127.0.0.1|5173').http, true)
  assert.equal(targets.get('127.0.0.1|24678').http, true)
  assert.equal(targets.get('127.0.0.1|9001').http, true)
})

test('buildSnapshot marks degraded, unreachable and stopping states', () => {
  const base = fixture()
  const failing = new Map(base.probes)
  failing.set('127.0.0.1|5173', { tcp: true, latencyMs: 40, httpStatus: 502, checkedAt: NOW })
  assert.equal(byId(buildSnapshot({ ...base, probes: failing }), 'job:bash-j1').status, 'degraded')

  const down = new Map(base.probes)
  down.set('127.0.0.1|5173', { tcp: false, error: 'ECONNREFUSED', checkedAt: NOW })
  down.set('127.0.0.1|24678', { tcp: false, error: 'ECONNREFUSED', checkedAt: NOW })
  assert.equal(byId(buildSnapshot({ ...base, probes: down }), 'job:bash-j1').status, 'unreachable')

  // One refused port while another is still unprobed is not yet unreachable and not yet healthy.
  const partial = new Map(base.probes)
  partial.set('127.0.0.1|5173', { tcp: false, error: 'ECONNREFUSED', checkedAt: NOW })
  assert.equal(byId(buildSnapshot({ ...base, probes: partial }), 'job:bash-j1').status, 'probing')

  const stopping = fixture()
  stopping.jobs = stopping.jobs.map(job => job.id === 'bash-j1' ? { ...job, status: 'stopping' } : job)
  const stoppingSnapshot = buildSnapshot(stopping)
  assert.equal(byId(stoppingSnapshot, 'job:bash-j1').status, 'stopping')
  assert.equal(stoppingSnapshot.stats.stopping, 1)
  assert.equal(stoppingSnapshot.stats.running, 1)

  // Degraded and unreachable services are counted separately from running and stopped.
  const degradedSnapshot = buildSnapshot({ ...base, probes: failing })
  assert.equal(degradedSnapshot.stats.running, 1)
  assert.equal(degradedSnapshot.stats.degraded, 1)
  assert.equal(degradedSnapshot.stats.stopped, 0)
})

test('buildSnapshot never returns the same job twice', () => {
  const base = fixture()
  const doubled = [...base.jobs, ...base.jobs]
  const snapshot = buildSnapshot({ ...base, jobs: doubled })
  assert.equal(snapshot.services.length, 7)
})

test('two live jobs running the same command claim their own process trees by start window', () => {
  const procs = [
    { pid: 50, ppid: 1, name: 'harness.exe', cmd: 'harness.exe', start: NOW - 600000 },
    { pid: 600, ppid: 50, name: 'bash.exe', cmd: 'bash.exe -c "npm run dev"', start: NOW - 100000 },
    { pid: 601, ppid: 600, name: 'node.exe', cmd: 'node vite.js --port 6000', start: NOW - 99000 },
    { pid: 100, ppid: 50, name: 'bash.exe', cmd: 'bash.exe -c "npm run dev"', start: NOW - 30000 },
    { pid: 101, ppid: 100, name: 'node.exe', cmd: 'node vite.js --port 5173', start: NOW - 29000 },
  ]
  const ports = [
    { pid: 601, address: '127.0.0.1', port: 6000, family: 'IPv4' },
    { pid: 101, address: '127.0.0.1', port: 5173, family: 'IPv4' },
  ]
  const jobs = [
    { id: 'bash-old', kind: 'bash', label: 'npm run dev', owner: 's1', status: 'running', startedAt: NOW - 100000 },
    { id: 'bash-new', kind: 'bash', label: 'npm run dev', owner: 's2', status: 'running', startedAt: NOW - 30000 },
  ]
  const snapshot = buildSnapshot({
    jobs, terminals: [],
    workspaces: [
      { id: 'ws-old', title: '旧项目', path: 'D:\\old', sessionIds: ['s1'], headers: [{ id: 's1' }] },
      { id: 'ws-new', title: '新项目', path: 'D:\\new', sessionIds: ['s2'], headers: [{ id: 's2' }] },
    ],
    scan: { at: NOW, ports, procs, errors: [] }, probes: new Map(), now: NOW,
  })
  assert.deepEqual(byId(snapshot, 'job:bash-old').ports.map(port => port.port), [6000])
  assert.equal(byId(snapshot, 'job:bash-old').workspaceId, 'ws-old')
  assert.deepEqual(byId(snapshot, 'job:bash-new').ports.map(port => port.port), [5173])
  assert.equal(byId(snapshot, 'job:bash-new').workspaceId, 'ws-new')
})

test('buildSnapshot redacts credentials in commands and ignores terminals without a matching process', () => {
  const base = fixture()
  base.jobs = [...base.jobs, {
    id: 'bash-secret', kind: 'bash', label: 'API_TOKEN=super-secret node server.js --password hunter2', owner: 's1', status: 'completed', startedAt: NOW - 1000, finishedAt: NOW - 900,
  }]
  base.terminals = [...base.terminals, { owner: 's9', sessionId: 'ghost', name: 'ghost', type: 'bash', pid: 999999, status: { kind: 'running' } }]
  const snapshot = buildSnapshot(base)
  const secret = byId(snapshot, 'job:bash-secret')
  assert.equal(secret.command.includes('super-secret'), false)
  assert.equal(secret.command.includes('hunter2'), false)
  assert.equal(secret.command.includes('API_TOKEN=***'), true)
  assert.equal(snapshot.services.some(service => service.id === 'terminal:s9:ghost'), false)
})

test('Board aggregates jobs across live agents, probes claimed ports and keeps the last good reading on scanner failure', async () => {
  const procs = [
    { pid: 50, ppid: 1, name: 'DeepSeek Harness.exe', cmd: 'DeepSeek Harness.exe', start: 1 },
    { pid: 100, ppid: 50, name: 'bash.exe', cmd: 'bash.exe -c "npm run dev"', start: 1000 },
    { pid: 101, ppid: 100, name: 'node.exe', cmd: 'node vite.js', start: 1100 },
    { pid: 200, ppid: 50, name: 'pwsh.exe', cmd: 'pwsh -NoLogo', start: 1000 },
    { pid: 201, ppid: 200, name: 'node.exe', cmd: 'node server.js', start: 1100 },
  ]
  const ports = [
    { pid: 101, address: '127.0.0.1', port: 5173, family: 'IPv4' },
    { pid: 201, address: '127.0.0.1', port: 8080, family: 'IPv4' },
  ]
  const jobA = { id: 'bash-a', kind: 'bash', label: 'npm run dev', owner: 's1', status: 'running', startedAt: 900 }
  const jobB = { id: 'bash-b', kind: 'bash', label: 'node api.js', owner: 's2', status: 'running', startedAt: 900 }
  const shared = { id: 'bash-shared', kind: 'bash', label: 'shared worker', status: 'running', startedAt: 950 }
  const term = { sessionId: 'term-2', name: 'main', type: 'bash', pid: 200, status: { kind: 'running' }, control: 'agent' }
  const services = {
    agents: { list: () => [{ id: 's1' }, { id: 's2' }] },
    jobs: {
      list(caller) {
        if (caller === 's1') return [jobA, shared]
        if (caller === 's2') return [jobB, shared]
        return [shared]
      },
    },
    terminals: { list: agent => agent.id === 's2' ? [term] : [] },
    workspaceRegistry: {
      list: () => [{ id: 'ws1', title: 'W', path: 'C:\\w', sessionIds: ['s1', 's2'], getSessionHeaders: () => [] }],
    },
  }
  const readings = []
  const scanners = [
    { portsOk: true, procsOk: true, ports, procs, errors: [] },
    { portsOk: false, procsOk: true, ports: [], procs, errors: ['netstat: boom'] },
    { portsOk: true, procsOk: true, ports: [], procs: [], errors: [] },
  ]
  const scanner = { async scan() { return scanners[Math.min(readings.length - 1, scanners.length - 1)] } }
  const probeCalls = []
  const board = new Board({
    getContext: () => ({ get: name => services[name] }),
    scanner,
    probe: async (target) => {
      probeCalls.push(target)
      return { tcp: true, latencyMs: 1, checkedAt: 1 }
    },
    scanIntervalMs: 60000,
    idleScanIntervalMs: 120000,
    now: () => 1000,
  })
  board.stopped = false
  readings.push(1)

  await board.refresh()
  let snapshot = board.snapshot()
  assert.equal(snapshot.probeTargets, undefined)
  assert.equal(snapshot.scan.stale, false)
  assert.equal(snapshot.services.length, 4)
  assert.equal(snapshot.services.filter(service => service.id === 'job:bash-shared').length, 1)
  assert.equal(byId(snapshot, 'terminal:s2:term-2').ports[0].port, 8080)
  assert.equal(byId(snapshot, 'job:bash-a').ports[0].port, 5173)
  assert.equal(byId(snapshot, 'job:bash-b').ports.length, 0)

  await new Promise(resolve => setImmediate(resolve))
  snapshot = board.snapshot()
  assert.equal(probeCalls.length, 2)
  assert.deepEqual(probeCalls.map(call => call.port).sort((a, b) => a - b), [5173, 8080])
  assert.equal(byId(snapshot, 'job:bash-a').ports[0].tcp, true)
  assert.equal(byId(snapshot, 'job:bash-a').ports[0].latencyMs, 1)

  // A fresh cache entry suppresses a second probe in the same window.
  snapshot = board.snapshot()
  assert.equal(probeCalls.length, 2)

  // Failed port reading: keep the last good table and report staleness.
  readings.push(2)
  await board.refresh()
  snapshot = board.snapshot()
  assert.equal(snapshot.scan.stale, true)
  assert.equal(snapshot.scan.portsOk, false)
  assert.ok(snapshot.scan.errors.includes('netstat: boom'))
  assert.equal(byId(snapshot, 'job:bash-a').ports[0].port, 5173)

  // Successful empty reading: ports disappear, jobs remain as portless tasks.
  readings.push(3)
  await board.refresh()
  snapshot = board.snapshot()
  assert.equal(snapshot.scan.stale, false)
  assert.equal(snapshot.stats.services, 0)
  // The terminal has no listening port any more, so only the three jobs remain.
  assert.equal(snapshot.services.length, 3)
  assert.equal(byId(snapshot, 'job:bash-a').ports.length, 0)

  board.stop()
  assert.equal(board.timer, null)
})
