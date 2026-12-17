/**
 * The service catalog: derive service rows from DSH background jobs, PTY
 * terminal snapshots, the workspace registry and one local scan of listening
 * sockets. `buildSnapshot` is pure; `Board` owns the timer, the scan cache
 * and the probe cache.
 */
import os from 'node:os'
import fs from 'node:fs'
import {
  ancestorChain, basename, commandMatches, deriveName, indexProcesses, isDescendantOf,
  isLocalAddress, normalizeSpace, probeHostFor, redactCommand,
} from './parsers.js'
import { createScanner } from './scanner.js'
import { probeEndpoint } from './probe.js'
import { collectWebTerminals } from './web-terminals.js'
import { buildJobLog, buildTerminalLog, LOG_CAP_BYTES } from './logs.js'

const COMMON_HTTP_PORTS = new Set([
  80, 443, 3000, 3001, 3002, 4200, 5000, 5173, 5174, 5500, 7000, 7070, 8000, 8001,
  8080, 8081, 8088, 8090, 8443, 8888, 9000, 9090, 9229, 24678,
])

const HTTP_PROCESS_HINT = /node|vite|webpack|next-server|nuxt|nginx|caddy|httpd|apache|python|uvicorn|gunicorn|flask|django|rails|puma|php|java|dotnet|deno|bun|envoy|traefik|hugo|astro|parcel|esbuild|live-server|serve\b/i

/** Normalize a path for matching: forward slashes, no trailing separator, case-insensitive on Windows. */
function normalizePathForMatch(value, platform) {
  let normalized = String(value ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (platform === 'win32') normalized = normalized.toLowerCase()
  return normalized
}

const ARGFILE_MAX_BYTES = 256 * 1024

/**
 * Read a JVM `@argfile` referenced by a command line, for workspace matching
 * only. Guarded: absolute path, regular file, size cap, must look like text.
 * Never executed, never written; the contents are not stored or displayed.
 */
function argfileText(cmd) {
  const match = /(?:^|\s)@([A-Za-z]:[\\/][^\s"]+)/.exec(String(cmd ?? ''))
  if (!match) return ''
  try {
    const stat = fs.statSync(match[1])
    if (!stat.isFile() || stat.size > ARGFILE_MAX_BYTES) return ''
    const buf = fs.readFileSync(match[1])
    if (buf.includes(0)) return ''
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

const PATH_BOUNDARY = new Set(['/', '\\', '"', "'", ';', ' ', ':', ',', ')'])

/**
 * Find the longest registered workspace whose path occurs in the text at a
 * path boundary. `workspacePaths` must be pre-normalized and sorted longest
 * first so the most specific enclosing workspace wins.
 */
function workspaceFromText(text, workspacePaths, platform) {
  const normalized = normalizePathForMatch(text, platform)
  if (!normalized) return null
  for (const workspace of workspacePaths) {
    let index = normalized.indexOf(workspace.path)
    while (index >= 0) {
      const after = normalized[index + workspace.path.length]
      if (after === undefined || PATH_BOUNDARY.has(after)) return workspace.id
      index = normalized.indexOf(workspace.path, index + 1)
    }
  }
  return null
}

const isLive = status => status === 'running' || status === 'stopping'
const isTerminalStatus = status => status === 'completed' || status === 'killed' || status === 'failed'

function addressRank(address) {
  const value = String(address).toLowerCase()
  if (value === '0.0.0.0' || value === '::') return 1
  return isLocalAddress(value) ? 0 : 2
}

/**
 * Combine a task lifecycle with what the port probes have actually reported.
 * An unprobed port is not evidence of health: until at least one port answers
 * the row stays in `probing`, which the browser draws as a neutral "checking"
 * state and keeps out of both the running and the unhealthy counters.
 */
function computeStatus(rawStatus, ports) {
  if (rawStatus === 'stopping') return 'stopping'
  if (rawStatus === 'running') {
    if (ports.length === 0) return rawStatus
    if (ports.some(port => typeof port.httpStatus === 'number' && port.httpStatus >= 500)) return 'degraded'
    if (ports.every(port => port.tcp === false)) return 'unreachable'
    if (ports.some(port => port.tcp === true)) return 'running'
    return 'probing'
  }
  if (isLive(rawStatus)) return rawStatus
  if (ports.length > 0) return 'orphan'
  return rawStatus
}

function stripTrailingSlash(text) {
  return String(text ?? '').replace(/[\\/]+$/, '')
}

/**
 * Build the browser-facing snapshot from already-collected inputs.
 *
 * @param {object} input
 * @param {Array} input.jobs - JobView rows from every live agent (deduped here too)
 * @param {Array} input.terminals - `{ owner, sessionId, name?, type?, pid?, status?, control? }`
 * @param {Array} input.workspaces - `{ id, title, path, sessionIds, headers }`
 * @param {object} input.scan - `{ at, ports, procs, errors }`
 * @param {Map} input.probes - probe cache keyed by `host|port`
 * @param {number} input.now
 */
export function buildSnapshot(input = {}) {
  const now = input.now ?? Date.now()
  const platform = input.platform ?? process.platform
  const scan = input.scan ?? { at: 0, ports: [], procs: [], errors: [] }
  const probes = input.probes ?? new Map()
  const listeners = Array.isArray(scan.ports) ? scan.ports : []
  const procs = Array.isArray(scan.procs) ? scan.procs : []
  const procMap = indexProcesses(procs)

  const seenJobs = new Set()
  const jobs = []
  for (const job of input.jobs ?? []) {
    if (!job || seenJobs.has(job.id)) continue
    seenJobs.add(job.id)
    jobs.push(job)
  }

  const workspaces = (input.workspaces ?? []).map((workspace) => ({
    id: String(workspace.id),
    title: workspace.title ?? '',
    path: workspace.path ?? '',
    sessionIds: (workspace.sessionIds ?? []).map(String),
    headers: workspace.headers ?? [],
  }))

  const wsBySession = new Map()
  const headerBySession = new Map()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds) wsBySession.set(sessionId, workspace.id)
    for (const header of workspace.headers) {
      if (!header || header.id == null) continue
      headerBySession.set(String(header.id), {
        parentSession: header.parentSession != null ? String(header.parentSession) : undefined,
      })
    }
  }
  // A terminal started in a Session that is not in any workspace account can
  // still be placed by the directory it was opened in. Workspace paths are
  // canonical; match an exact path or the longest enclosing prefix.
  const normalizePath = (value) => normalizePathForMatch(value, platform)
  const workspacePaths = workspaces
    .filter(workspace => typeof workspace.path === 'string' && workspace.path.trim() !== '')
    .map(workspace => ({ id: workspace.id, path: normalizePath(workspace.path) }))
    .sort((a, b) => b.path.length - a.path.length)
  const resolveWorkspaceByPath = (cwd) => {
    const directory = normalizePath(cwd)
    if (!directory) return null
    for (const workspace of workspacePaths) {
      if (directory === workspace.path || directory.startsWith(`${workspace.path}/`)) return workspace.id
    }
    return null
  }
  const resolveWorkspace = (sessionId, cwd) => {
    if (sessionId != null) {
      let current = String(sessionId)
      const seen = new Set()
      while (current && !seen.has(current) && seen.size < 16) {
        seen.add(current)
        if (wsBySession.has(current)) return wsBySession.get(current)
        current = headerBySession.get(current)?.parentSession
      }
    }
    return cwd ? resolveWorkspaceByPath(cwd) : null
  }

  // Each listening socket is claimed by at most one owner: a terminal first,
  // then the job whose command matches an ancestor of the owning process.
  // Two terminal sources exist: the Agent terminal registry and the right
  // sidebar's interactive terminals. Both are attributed by their shell pid.
  const terminalSources = [
    ...(input.terminals ?? []).map(terminal => ({ ...terminal, channel: 'agent-terminal' })),
    ...(input.webTerminals ?? []).map(terminal => ({ ...terminal, channel: 'sidebar' })),
  ]
  const claimed = new Array(listeners.length).fill(null)
  const terminalClaims = []
  for (const terminal of terminalSources) {
    if (!terminal || terminal.status?.kind !== 'running') continue
    if (!Number.isInteger(terminal.pid) || terminal.pid <= 0 || !procMap.has(terminal.pid)) continue
    const indexes = []
    listeners.forEach((listener, index) => {
      if (claimed[index]) return
      if (!isDescendantOf(listener.pid, terminal.pid, procMap)) return
      claimed[index] = { kind: 'terminal' }
      indexes.push(index)
    })
    if (indexes.length === 0) continue
    terminalClaims.push({ terminal, indexes })
  }

  const jobClaims = new Map()
  const proposals = []
  for (const job of jobs) {
    // A pty-send job is one backgrounded terminal input, not a service process.
    if (job.kind === 'pty-send') continue
    const label = typeof job.label === 'string' ? job.label : ''
    if (!label) continue
    const lo = (job.startedAt ?? 0) - 5000
    const hi = isTerminalStatus(job.status) ? (job.finishedAt ?? now) + 2000 : Infinity
    const weight = normalizeSpace(label).length
    for (let index = 0; index < listeners.length; index++) {
      if (claimed[index]) continue
      const chain = ancestorChain(listeners[index].pid, procMap)
      let matched = false
      for (const pid of chain) {
        const proc = procMap.get(pid)
        if (!proc) continue
        // proc.start is 0 when the platform did not report it: the time window
        // is enforced only when there is a real timestamp to compare.
        if (proc.start > 0 && (proc.start < lo || proc.start > hi)) continue
        if (commandMatches(proc.cmd, label)) {
          matched = true
          break
        }
      }
      if (matched) proposals.push({ index, job, weight, startedAt: job.startedAt ?? 0 })
    }
  }
  // Most specific label first. When two live jobs run the same command, the
  // newest job whose time window contains a process claims it: the older job
  // already owned its processes before the newer one started, so those fall
  // outside the newer job's window, while the newer job's processes are also
  // inside the older job's wider window.
  proposals.sort((a, b) => b.weight - a.weight || b.startedAt - a.startedAt || a.index - b.index)
  for (const proposal of proposals) {
    if (claimed[proposal.index]) continue
    claimed[proposal.index] = { kind: 'job' }
    const list = jobClaims.get(proposal.job.id) ?? []
    list.push(proposal.index)
    jobClaims.set(proposal.job.id, list)
  }

  // Third pass: listeners claimed by nobody. A process started synchronously
  // (Start-Process, nohup) or by a launcher that exits immediately has no live
  // terminal and no job record, and its ancestor chain is broken, so the two
  // passes above miss it. Attribute it to a workspace when a registered
  // workspace path occurs in its command line, following a JVM @argfile when
  // the command references one. These rows are plain workspace services: no
  // session, no job, no terminal, so they carry no log and cannot be stopped.
  const workspaceClaims = new Map()
  for (let index = 0; index < listeners.length; index++) {
    if (claimed[index]) continue
    const proc = procMap.get(listeners[index].pid)
    if (!proc) continue
    const workspaceId = workspaceFromText(`${proc.cmd ?? ''}\n${argfileText(proc.cmd)}`, workspacePaths, platform)
    if (!workspaceId) continue
    claimed[index] = { kind: 'workspace' }
    const list = workspaceClaims.get(workspaceId) ?? []
    list.push(index)
    workspaceClaims.set(workspaceId, list)
  }

  const probeTargets = []

  function buildPorts(indexes) {
    const grouped = new Map()
    for (const index of indexes) {
      const listener = listeners[index]
      let entry = grouped.get(listener.port)
      if (!entry) {
        entry = { port: listener.port, addresses: [], pids: [], primary: null, http: false }
        grouped.set(listener.port, entry)
      }
      if (!entry.addresses.includes(listener.address)) entry.addresses.push(listener.address)
      if (!entry.pids.includes(listener.pid)) entry.pids.push(listener.pid)
      const proc = procMap.get(listener.pid)
      if (COMMON_HTTP_PORTS.has(listener.port) || (proc && HTTP_PROCESS_HINT.test(`${proc.name} ${proc.cmd}`))) entry.http = true
      if (entry.primary === null || addressRank(listener.address) < addressRank(entry.primary.address)) entry.primary = listener
    }
    const ports = []
    for (const entry of [...grouped.values()].sort((a, b) => a.port - b.port)) {
      const primary = entry.primary
      const host = probeHostFor(primary.address)
      const key = `${host}|${entry.port}`
      const probe = probes.get(key)
      const local = isLocalAddress(primary.address)
      const displayHost = host.includes(':') ? `[${host}]` : host
      // Only a port that answered HTTP with a real status gets a clickable
      // http:// link. A TCP-only listener may speak any protocol, and an HTTPS
      // listener is not TLS-handshaked by this probe, so neither is guessed.
      const answeredHttp = typeof probe?.httpStatus === 'number' && probe.httpStatus >= 100
      const url = local && answeredHttp ? `http://${displayHost}:${entry.port}` : undefined
      probeTargets.push({ key, host, port: entry.port, http: entry.http })
      ports.push({
        port: entry.port,
        addresses: entry.addresses,
        pid: entry.pids[0],
        pids: entry.pids,
        url: url ?? null,
        loopback: local,
        tcp: probe ? probe.tcp : null,
        httpStatus: typeof probe?.httpStatus === 'number' ? probe.httpStatus : null,
        latencyMs: typeof probe?.latencyMs === 'number' ? probe.latencyMs : null,
        probeError: probe?.error ?? null,
        checkedAt: probe?.checkedAt ?? null,
      })
    }
    return ports
  }

  const services = []

  for (const { terminal, indexes } of terminalClaims) {
    const owner = String(terminal.owner)
    const channel = terminal.channel === 'sidebar' ? 'sidebar' : 'agent-terminal'
    const ports = buildPorts(indexes)
    if (ports.length === 0) continue
    const rawStatus = 'running'
    // Name the row after the program that owns the port (for example
    // "node vite.js" or "python http.server") instead of the shell's title;
    // the title stays available as terminalName for the details line. A user
    // terminal usually keeps a generic title such as "终端 1".
    const listenerPid = ports[0]?.pid
    const listenerProc = listenerPid != null ? procMap.get(listenerPid) : undefined
    const processName = listenerProc && typeof listenerProc.cmd === 'string' && listenerProc.cmd.trim() !== ''
      ? deriveName(listenerProc.cmd)
      : ''
    const fallbackName = terminal.name ? basename(terminal.name) : (terminal.type || 'terminal')
    services.push({
      id: channel === 'sidebar' ? `terminal:web:${owner}:${terminal.sessionId}` : `terminal:${owner}:${terminal.sessionId}`,
      kind: 'terminal',
      name: processName || fallbackName,
      command: '',
      jobKind: null,
      rawStatus,
      status: computeStatus(rawStatus, ports),
      workspaceId: resolveWorkspace(owner, terminal.cwd),
      sessionId: owner,
      pid: terminal.pid ?? null,
      ports,
      startedAt: null,
      finishedAt: null,
      uptimeMs: null,
      exitCode: null,
      detail: null,
      progress: null,
      terminalId: String(terminal.sessionId ?? ''),
      outputTotal: null,
      outputEarliest: null,
      terminalType: terminal.type ?? null,
      terminalControl: terminal.control ?? null,
      terminalOrigin: terminal.origin ?? null,
      terminalChannel: channel,
      terminalName: terminal.name ?? null,
    })
  }

  for (const job of jobs) {
    if (job.kind === 'pty-send') continue
    const ports = buildPorts(jobClaims.get(job.id) ?? [])
    const owner = job.owner != null ? String(job.owner) : null
    const rawStatus = job.status
    const label = typeof job.label === 'string' ? job.label : ''
    const startedAt = typeof job.startedAt === 'number' ? job.startedAt : null
    const finishedAt = typeof job.finishedAt === 'number' ? job.finishedAt : null
    const live = isLive(rawStatus)
    services.push({
      id: `job:${job.id}`,
      kind: 'job',
      jobId: String(job.id),
      name: deriveName(label),
      command: redactCommand(label).slice(0, 2000),
      jobKind: job.kind ?? null,
      rawStatus,
      status: computeStatus(rawStatus, ports),
      workspaceId: resolveWorkspace(owner),
      sessionId: owner,
      pid: ports[0]?.pid ?? null,
      ports,
      startedAt,
      finishedAt,
      uptimeMs: live && startedAt !== null ? Math.max(0, now - startedAt) : null,
      exitCode: typeof job.exitCode === 'number' ? job.exitCode : null,
      detail: typeof job.detail === 'string' ? job.detail.slice(0, 240) : null,
      progress: typeof job.progress === 'string' ? job.progress.slice(0, 240) : null,
      terminalId: null,
      outputTotal: typeof job.output?.total === 'number' ? job.output.total : null,
      outputEarliest: typeof job.output?.earliest === 'number' ? job.output.earliest : null,
      terminalType: null,
      terminalControl: null,
      terminalOrigin: null,
      terminalChannel: null,
      terminalName: null,
    })
  }

  for (const [workspaceId, indexes] of workspaceClaims) {
    const ports = buildPorts(indexes)
    if (ports.length === 0) continue
    const listenerPid = ports[0]?.pid
    const listenerProc = listenerPid != null ? procMap.get(listenerPid) : undefined
    const cmd = typeof listenerProc?.cmd === 'string' ? listenerProc.cmd : ''
    services.push({
      id: `process:${workspaceId}`,
      kind: 'process',
      name: deriveName(cmd) || (listenerProc?.name ?? 'process'),
      command: redactCommand(cmd).slice(0, 2000),
      jobKind: null,
      rawStatus: 'running',
      status: computeStatus('running', ports),
      workspaceId,
      sessionId: null,
      pid: listenerPid ?? null,
      ports,
      startedAt: listenerProc && listenerProc.start > 0 ? listenerProc.start : null,
      finishedAt: null,
      uptimeMs: listenerProc && listenerProc.start > 0 ? Math.max(0, now - listenerProc.start) : null,
      exitCode: null,
      detail: null,
      progress: null,
      terminalId: null,
      outputTotal: null,
      outputEarliest: null,
      terminalType: null,
      terminalControl: null,
      terminalOrigin: null,
      terminalChannel: null,
      terminalName: null,
    })
  }

  services.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id))

  const stats = {
    services: 0, running: 0, stopping: 0, probing: 0, degraded: 0, unreachable: 0, orphan: 0, stopped: 0, tasks: 0,
  }
  for (const service of services) {
    if (service.ports.length === 0) {
      if (isLive(service.rawStatus)) stats.tasks++
      continue
    }
    stats.services++
    switch (service.status) {
      case 'running': stats.running++; break
      case 'stopping': stats.stopping++; break
      case 'probing': stats.probing++; break
      case 'degraded': stats.degraded++; break
      case 'unreachable': stats.unreachable++; break
      case 'orphan': stats.orphan++; break
      default: stats.stopped++ // completed, killed, failed
    }
  }

  return {
    ok: true,
    generatedAt: now,
    hostName: input.hostName ?? os.hostname(),
    platform,
    workspaces,
    services,
    stats,
    probeTargets,
  }
}

function attempt(errors, fn, fallback) {
  try {
    const value = fn()
    return value ?? fallback
  } catch (error) {
    errors.push(String(error?.message ?? error).slice(0, 200))
    return fallback
  }
}

/** Owns the scan timer, cached readings and the probe cache for one Host. */
export class Board {
  constructor(options = {}) {
    this.getContext = options.getContext
    this.scanner = options.scanner ?? createScanner({ platform: options.platform ?? process.platform })
    this.now = options.now ?? (() => Date.now())
    this.hostName = options.hostName ?? os.hostname()
    this.platform = options.platform ?? process.platform
    this.scanIntervalMs = options.scanIntervalMs ?? 4000
    this.idleScanIntervalMs = options.idleScanIntervalMs ?? 15000
    this.probeTimeoutMs = options.probeTimeoutMs ?? 1200
    this.probeRefreshMs = options.probeRefreshMs ?? 5000
    this.lastScan = { at: 0, durationMs: 0, ports: [], procs: [], errors: [], portsOk: false, procsOk: false }
    this.probeCache = new Map()
    this.probing = new Set()
    this.timer = null
    this.scanning = null
    this.stopped = true
    this.readErrors = []
    this.agentRefs = new Map()
    this.probe = options.probe ?? probeEndpoint
  }

  start() {
    this.stopped = false
    this.arm(0)
  }

  stop() {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.probeCache.clear()
    this.probing.clear()
  }

  arm(delay) {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.refresh()
    }, delay ?? this.nextDelay())
    this.timer.unref?.()
  }

  collectInputs() {
    const ctx = this.getContext()
    const errors = []
    this.readErrors = errors
    const agents = attempt(errors, () => ctx.get('agents')?.list() ?? [], [])
    const jobsSvc = ctx.get('jobs')
    const terminalsSvc = ctx.get('terminals')
    const terminalController = ctx.get('terminalController')
    const registry = ctx.get('workspaceRegistry')

    const jobs = new Map()
    for (const job of attempt(errors, () => jobsSvc?.list() ?? [], [])) jobs.set(job.id, job)
    const terminals = []
    // Agent-terminal reads need the exact live owner object, not just its id.
    this.agentRefs.clear()
    for (const agent of agents) {
      if (!agent || agent.id == null) continue
      this.agentRefs.set(String(agent.id), agent)
      for (const job of attempt(errors, () => jobsSvc?.list(agent.id) ?? [], [])) jobs.set(job.id, job)
      for (const terminal of attempt(errors, () => terminalsSvc?.list(agent) ?? [], [])) {
        if (!terminal) continue
        terminals.push({
          owner: String(agent.id),
          sessionId: String(terminal.sessionId),
          name: terminal.name,
          type: terminal.type,
          pid: terminal.pid,
          status: terminal.status,
          control: terminal.control,
        })
      }
    }
    const webResult = collectWebTerminals(terminalController)
    for (const message of webResult.errors) errors.push(message)
    const workspaces = attempt(errors, () => registry?.list() ?? [], []).map((workspace) => ({
      id: String(workspace.id),
      title: workspace.title ?? '',
      path: workspace.path ?? '',
      sessionIds: attempt(errors, () => [...(workspace.sessionIds ?? [])].map(String), []),
      headers: attempt(errors, () => [...(workspace.getSessionHeaders?.() ?? [])].map(header => ({
        id: String(header.id),
        parentSession: header.parentSession != null ? String(header.parentSession) : undefined,
      })), []),
    }))
    return { jobs: [...jobs.values()], terminals, webTerminals: webResult.terminals, workspaces }
  }

  /** Line bound for one terminal log page. */
  static LOG_MAX_LINES = 1000

  /**
   * Read the log of one service row by its board id. The row is resolved from
   * the current snapshot, so the caller only needs the id the board itself
   * handed out; owner authorization and terminal identity come from Host
   * state, never from the request. Jobs read their output ring without moving
   * the model cursor; terminals read a newest-relative scrollback page.
   *
   * @param {string} id - a service id from the latest snapshot
   * @param {{ cursor?: number, lines?: number }} request - job: byte offset; terminal: newest-relative line offset
   * @returns {Promise<object>} `{ ok, kind, text, ... }` or `{ ok: false, status, error }`
   */
  async readLog(id, request = {}) {
    let service = this.snapshot().services.find(item => item.id === id)
    // A first call before any scan has finished runs the scan in the
    // background; wait for that first pass, then resolve against the fresh
    // snapshot so log ids stay valid before the board's own timer has fired.
    if (!service && this.lastScan.at === 0 && this.scanning) {
      await this.scanning
      service = this.snapshot().services.find(item => item.id === id)
    }
    if (!service) return { ok: false, status: 404, error: 'service not found' }
    return this.readLogResolved(service, request)
  }

  /** Log read for an already-resolved snapshot row. */
  async readLogResolved(service, request) {
    const ctx = this.getContext()
    const cursorRaw = Number(request.cursor)
    const cursor = Number.isInteger(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0
    const linesRaw = Number(request.lines)
    const lines = Number.isInteger(linesRaw) && linesRaw >= 1
      ? Math.min(linesRaw, Board.LOG_MAX_LINES)
      : 400
    const fail = (status, error) => ({ ok: false, status, error })

    if (service.kind === 'job') {
      const jobs = ctx.get('jobs')
      if (!jobs || typeof jobs.readAt !== 'function') return fail(503, '后台任务注册表不可用')
      let read
      try {
        read = jobs.readAt(service.jobId, cursor, service.sessionId ?? undefined)
      } catch (error) {
        return fail(502, String(error?.message ?? error).slice(0, 200))
      }
      return { ok: true, kind: 'job', ...buildJobLog(read, LOG_CAP_BYTES) }
    }

    if (service.kind !== 'terminal' || !service.terminalId) return fail(404, '该服务没有可读的日志来源')
    const offset = cursor
    if (service.terminalChannel === 'sidebar') {
      const controller = ctx.get('terminalController')
      if (!controller || typeof controller.readScreen !== 'function') return fail(503, '右侧栏终端服务不可用')
      try {
        const page = await controller.readScreen(
          { id: service.sessionId },
          service.terminalId,
          { offset, count: lines, maxBytes: LOG_CAP_BYTES },
        )
        return { ok: true, kind: 'terminal', ...buildTerminalLog(page) }
      } catch (error) {
        return fail(502, String(error?.message ?? error).slice(0, 200))
      }
    }
    const terminals = ctx.get('terminals')
    if (!terminals || typeof terminals.read !== 'function') return fail(503, '终端注册表不可用')
    const agent = this.agentRefs.get(String(service.sessionId))
    if (!agent) return fail(410, '该会话已结束，Agent 终端日志不可用')
    try {
      const page = terminals.read(agent, service.terminalId, { offset, count: lines })
      return { ok: true, kind: 'terminal', ...buildTerminalLog(page) }
    } catch (error) {
      return fail(502, String(error?.message ?? error).slice(0, 200))
    }
  }

  hasActivity() {
    try {
      const inputs = this.collectInputs()
      if (inputs.terminals.length > 0 || (inputs.webTerminals?.length ?? 0) > 0) return true
      return inputs.jobs.some(job => isLive(job.status))
    } catch {
      return false
    }
  }

  nextDelay() {
    return this.hasActivity() ? this.scanIntervalMs : this.idleScanIntervalMs
  }

  async refresh() {
    if (this.scanning) return this.scanning
    const started = this.now()
    this.scanning = (async () => {
      let result
      try {
        result = await this.scanner.scan()
      } catch (error) {
        result = { ports: [], procs: [], errors: [String(error?.message ?? error).slice(0, 200)], portsOk: false, procsOk: false }
      }
      if (this.stopped) return
      const previous = this.lastScan
      const portsOk = result.portsOk === true
      const procsOk = result.procsOk === true
      this.lastScan = {
        at: this.now(),
        durationMs: Math.max(0, this.now() - started),
        ports: portsOk ? result.ports ?? [] : previous.ports,
        procs: procsOk ? result.procs ?? [] : previous.procs,
        errors: Array.isArray(result.errors) ? result.errors : [],
        portsOk,
        procsOk,
        stale: !(portsOk && procsOk),
      }
      const cutoff = this.now() - 60000
      for (const [key, value] of this.probeCache) {
        if (value && value.checkedAt < cutoff) this.probeCache.delete(key)
      }
    })().finally(() => {
      this.scanning = null
      this.arm()
    })
    return this.scanning
  }

  kickProbes(targets) {
    const now = this.now()
    for (const target of targets) {
      const cached = this.probeCache.get(target.key)
      if (cached && typeof cached.checkedAt === 'number' && now - cached.checkedAt < this.probeRefreshMs) continue
      if (this.probing.has(target.key)) continue
      this.probing.add(target.key)
      const run = this.probe({ host: target.host, port: target.port, http: target.http === true, timeoutMs: this.probeTimeoutMs })
      Promise.resolve(run).then((reading) => {
        if (this.stopped) return
        this.probeCache.set(target.key, reading)
      }, () => {}).finally(() => this.probing.delete(target.key))
    }
  }

  /** Synchronous snapshot of current DSH state plus the last local scan. */
  snapshot() {
    if (this.lastScan.at === 0 && !this.scanning && !this.stopped) void this.refresh()
    const inputs = this.collectInputs()
    const built = buildSnapshot({
      ...inputs,
      scan: this.lastScan,
      probes: this.probeCache,
      now: this.now(),
      hostName: this.hostName,
      platform: this.platform,
    })
    const { probeTargets, ...rest } = built
    this.kickProbes(probeTargets)
    return {
      ...rest,
      scan: {
        at: this.lastScan.at,
        durationMs: this.lastScan.durationMs,
        errors: [...(this.lastScan.errors ?? []), ...this.readErrors].slice(0, 8),
        stale: this.lastScan.stale === true || this.lastScan.at === 0,
        portsOk: this.lastScan.portsOk === true,
        procsOk: this.lastScan.procsOk === true,
      },
    }
  }
}
