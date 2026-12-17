import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ancestorChain, commandMatches, deriveName, indexProcesses, isDescendantOf, normalizePowerShellProcs,
  parseLsof, parseNetstatWindows, parsePs, parseSs, probeHostFor, redactCommand, splitHostPort,
} from '../src/parsers.js'

test('splitHostPort understands IPv4, bracketed IPv6 and wildcards', () => {
  assert.deepEqual(splitHostPort('127.0.0.1:5173'), { address: '127.0.0.1', port: 5173, family: 'IPv4' })
  assert.deepEqual(splitHostPort('[::1]:3000'), { address: '::1', port: 3000, family: 'IPv6' })
  assert.deepEqual(splitHostPort('[::]:8080'), { address: '::', port: 8080, family: 'IPv6' })
  assert.deepEqual(splitHostPort('*:3000'), { address: '0.0.0.0', port: 3000, family: 'IPv4' })
  assert.equal(splitHostPort('nonsense'), undefined)
  assert.equal(splitHostPort('127.0.0.1:0'), undefined)
  assert.equal(probeHostFor('0.0.0.0'), '127.0.0.1')
  assert.equal(probeHostFor('::'), '::1')
})

test('parseNetstatWindows keeps only listening TCP rows', () => {
  const sample = [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       102',
    '  TCP    127.0.0.1:5173         127.0.0.1:51000        ESTABLISHED     102',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       102',
    '  TCP    [::1]:3000             [::]:0                 LISTENING       201',
    '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4',
    '  TCP    [::]:135               [::]:0                 LISTENING       880',
  ].join('\r\n')
  assert.deepEqual(parseNetstatWindows(sample), [
    { address: '127.0.0.1', port: 5173, family: 'IPv4', pid: 102 },
    { address: '::1', port: 3000, family: 'IPv6', pid: 201 },
    { address: '0.0.0.0', port: 445, family: 'IPv4', pid: 4 },
    { address: '::', port: 135, family: 'IPv6', pid: 880 },
  ])
})

test('parseSs reads one record per user pid and ignores non-listening rows', () => {
  const sample = [
    'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process',
    'LISTEN 0      511          127.0.0.1:3000      0.0.0.0:*     users:(("node",pid=4321,fd=21))',
    'LISTEN 0      4096               *:8080            *:*     users:(("nginx",pid=11,fd=6),("nginx",pid=12,fd=7))',
    'ESTAB  0      0         127.0.0.1:3000    127.0.0.1:40000 users:(("node",pid=4321,fd=22))',
    'LISTEN 0      511            [::1]:3000         [::]:*     users:(("node",pid=4321,fd=23))',
    'LISTEN 0      128                 *:22              *:*     users:(("sshd",pid=1,fd=3))',
  ].join('\n')
  assert.deepEqual(parseSs(sample), [
    { address: '127.0.0.1', port: 3000, family: 'IPv4', pid: 4321 },
    { address: '0.0.0.0', port: 8080, family: 'IPv4', pid: 11 },
    { address: '0.0.0.0', port: 8080, family: 'IPv4', pid: 12 },
    { address: '::1', port: 3000, family: 'IPv6', pid: 4321 },
    { address: '0.0.0.0', port: 22, family: 'IPv4', pid: 1 },
  ])
})

test('parseLsof groups names under their process block', () => {
  const sample = ['p321', 'cnode', 'f20', 'n127.0.0.1:5173', 'n[::1]:5173', 'p888', 'cpython3.12', 'f5', 'n*:8000'].join('\n')
  assert.deepEqual(parseLsof(sample), [
    { address: '127.0.0.1', port: 5173, family: 'IPv4', pid: 321 },
    { address: '::1', port: 5173, family: 'IPv6', pid: 321 },
    { address: '0.0.0.0', port: 8000, family: 'IPv4', pid: 888 },
  ])
})

test('parsePs and normalizePowerShellProcs produce the same process shape', () => {
  const ps = parsePs('  100     50 /usr/bin/node /srv/app/server.js --port 3000\n  101    100 /bin/sh -c npm run dev\n')
  assert.deepEqual(ps.map(proc => [proc.pid, proc.ppid, proc.name, proc.cmd]), [
    [100, 50, 'node', '/usr/bin/node /srv/app/server.js --port 3000'],
    [101, 100, 'sh', '/bin/sh -c npm run dev'],
  ])
  const single = normalizePowerShellProcs(JSON.stringify({
    pid: 100, ppid: 50, name: 'node.exe', cmd: 'node server.js', start: '2026-12-17T06:00:00.0000000Z',
  }))
  assert.equal(single.length, 1)
  assert.equal(single[0].pid, 100)
  assert.equal(single[0].cmd, 'node server.js')
  assert.equal(single[0].start, Date.parse('2026-12-17T06:00:00.0000000Z'))
  const list = normalizePowerShellProcs(JSON.stringify([
    { pid: 1, ppid: 0, name: 'System', cmd: null, start: null },
    { pid: 2, ppid: 1, name: 'node.exe', cmd: 'node a.js', start: 'not-a-date' },
  ]))
  assert.equal(list.length, 2)
  assert.equal(list[0].cmd, '')
  assert.equal(list[1].start, 0)
  assert.deepEqual(normalizePowerShellProcs(''), [])
  assert.deepEqual(normalizePowerShellProcs('not json'), [])
})

test('ancestorChain walks parents and stops at a missing parent or a cycle', () => {
  const procs = indexProcesses([{ pid: 100, ppid: 50 }, { pid: 101, ppid: 100 }, { pid: 102, ppid: 101 }])
  assert.deepEqual(ancestorChain(102, procs), [102, 101, 100, 50])
  assert.equal(isDescendantOf(102, 100, procs), true)
  assert.equal(isDescendantOf(100, 102, procs), false)
  const cyclic = indexProcesses([{ pid: 7, ppid: 8 }, { pid: 8, ppid: 7 }])
  assert.deepEqual(ancestorChain(7, cyclic), [7, 8])
})

test('commandMatches tolerates quoting, multi-line scripts and short token labels', () => {
  assert.equal(commandMatches('"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"', 'npm run dev'), true)
  assert.equal(commandMatches('pwsh -Command "cd D:\\app; pnpm run build"', 'cd D:\\app\npnpm run build'), true)
  assert.equal(commandMatches('node C:\\app\\server.js', 'node C:\\app\\server.js'), true)
  assert.equal(commandMatches('node vite.js --host', 'vite'), false)
  assert.equal(commandMatches('C:\\bin\\vite.exe --host', 'vite'), false)
  assert.equal(commandMatches('/usr/local/bin/vite --host', 'vite'), true)
  assert.equal(commandMatches('bash -lc "vite --host"', 'vite --host'), true)
  assert.equal(commandMatches('node server.js', 'npm run start'), false)
  assert.equal(commandMatches('', 'npm run dev'), false)
})

test('deriveName finds the useful part of a command line', () => {
  assert.equal(deriveName('npm run dev'), 'npm run dev')
  assert.equal(deriveName('pnpm run build --mode production'), 'pnpm run build')
  assert.equal(deriveName('cd "D:\\work app" && pnpm dev --host'), 'pnpm dev')
  assert.equal(deriveName('PORT=3000 node server.js'), 'node server.js')
  assert.equal(deriveName('python -m http.server 8000'), 'python http.server')
  assert.equal(deriveName('npx vite --host 0.0.0.0'), 'npx vite')
  assert.equal(deriveName('"C:\\Program Files\\nodejs\\node.exe" "D:\\apps\\api\\index.mjs" --port 3000'), 'node index.mjs')
  assert.equal(deriveName('C:\\tools\\caddy.exe run --config Caddyfile'), 'caddy.exe')
  assert.equal(deriveName('/usr/local/bin/uvicorn app.main:app --reload'), 'uvicorn')
  assert.equal(deriveName('   '), 'service')
})

test('redactCommand hides credentials without destroying the command shape', () => {
  assert.equal(redactCommand('psql postgres://admin:secret@db.local:5432/app'), 'psql postgres://admin:***@db.local:5432/app')
  assert.equal(redactCommand('API_TOKEN=abc123 node server.js'), 'API_TOKEN=*** node server.js')
  assert.equal(redactCommand('server --api-key sk-1234567890abcdef --port 3000'), 'server --api-key=*** --port 3000')
  assert.equal(redactCommand('curl -H "Authorization: Bearer abcdefghijklmnop" http://x'), 'curl -H "Authorization: ***" http://x')
  assert.equal(redactCommand('npm run dev -- --port 5173'), 'npm run dev -- --port 5173')
})
