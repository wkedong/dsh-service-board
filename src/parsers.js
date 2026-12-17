/**
 * Text parsers and process-tree helpers for the service board.
 *
 * Everything in this module is pure: operating-system text goes in, plain
 * records come out. Keeping the parsing here lets the matching rules be
 * tested against captured outputs without touching a real process table.
 */

/** Split "127.0.0.1:5173", "[::1]:5173" or "*:3000" into address and port. */
export function splitHostPort(text) {
  const value = String(text ?? '').trim()
  const at = value.lastIndexOf(':')
  if (at <= 0) return undefined
  let host = value.slice(0, at).trim()
  let port = Number(value.slice(at + 1))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return undefined
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  // ss prints a wildcard listener as "*"; netstat prints "0.0.0.0"; lsof prints "*".
  if (host === '*') host = '0.0.0.0'
  if (host === '::ffff:0.0.0.0' || host === '::ffff:*') host = '0.0.0.0'
  const family = host.includes(':') ? 'IPv6' : 'IPv4'
  return { address: host, port, family }
}

/**
 * Parse `netstat -ano -p TCP` on Windows.
 * Rows look like: TCP  127.0.0.1:5173  0.0.0.0:0  LISTENING  1234
 */
export function parseNetstatWindows(text) {
  const out = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5) continue
    if (parts[0].toUpperCase() !== 'TCP') continue
    if (parts[3].toUpperCase() !== 'LISTENING') continue
    if (!/^\d+$/.test(parts[4])) continue
    const local = splitHostPort(parts[1])
    if (!local) continue
    const pid = Number(parts[4])
    if (pid <= 0) continue
    out.push({ ...local, pid })
  }
  return dedupeListeners(out)
}

/**
 * Parse the output of `ss -ltnpH` (iproute2, Linux).
 * Rows look like: LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=1234,fd=20))
 */
export function parseSs(text) {
  const out = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5 || parts[0].toUpperCase() !== 'LISTEN') continue
    const local = splitHostPort(parts[3])
    if (!local) continue
    const users = parts.slice(5).join(' ')
    const pids = new Set()
    for (const match of users.matchAll(/pid=(\d+)/g)) pids.add(Number(match[1]))
    for (const pid of pids) {
      if (pid > 0) out.push({ ...local, pid })
    }
  }
  return dedupeListeners(out)
}

/**
 * Parse `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`.
 * The field output groups one process per `p<pid>` line and gives each open
 * TCP name on an `n<address>:<port>` line.
 */
export function parseLsof(text) {
  const out = []
  let pid = 0
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
      continue
    }
    if (!line.startsWith('n') || pid <= 0) continue
    const name = line.slice(1).replace(/\s+\(LISTEN\)\s*$/i, '').trim()
    const local = splitHostPort(name)
    if (local) out.push({ ...local, pid })
  }
  return dedupeListeners(out)
}

function dedupeListeners(list) {
  const seen = new Set()
  const out = []
  for (const item of list) {
    const key = `${item.pid}|${item.address}|${item.port}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

/**
 * Parse the process list from `ps -axww -o pid=,ppid=,args=` (Linux and macOS).
 * There is no start timestamp in this portable form; matching tolerates that.
 */
export function parsePs(text) {
  const out = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    const ppid = Number(match[2])
    const cmd = match[3].trim()
    if (pid <= 0) continue
    out.push({ pid, ppid, name: basename(firstToken(cmd)), cmd, start: 0 })
  }
  return out
}

/**
 * Normalize the JSON emitted by the Windows process snapshot script.
 * `ConvertTo-Json` returns a single object when only one process exists.
 */
export function normalizePowerShellProcs(value) {
  let decoded = value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return []
    try {
      decoded = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  const rows = Array.isArray(decoded) ? decoded : decoded && typeof decoded === 'object' ? [decoded] : []
  const out = []
  for (const row of rows) {
    const pid = Number(row.pid)
    if (!Number.isInteger(pid) || pid <= 0) continue
    const start = typeof row.start === 'string' && row.start !== '' ? Date.parse(row.start) : 0
    out.push({
      pid,
      ppid: Number(row.ppid) || 0,
      name: typeof row.name === 'string' ? row.name : '',
      cmd: typeof row.cmd === 'string' ? row.cmd : '',
      start: Number.isFinite(start) ? start : 0,
    })
  }
  return out
}

/** Normalize addresses to a comparable spelling. */
export function normalizeAddress(address) {
  let value = String(address ?? '').trim()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  if (value === '::ffff:127.0.0.1') return '127.0.0.1'
  return value.toLowerCase()
}

/** True when a listener address can be dialed from this machine over loopback. */
export function isLocalAddress(address) {
  const value = normalizeAddress(address)
  if (value === '0.0.0.0' || value === '::' || value === '*') return true
  if (value === '::1' || value === 'localhost') return true
  if (/^127\.\d+\.\d+\.\d+$/.test(value)) return true
  return false
}

/**
 * Host to dial for a listener address. Wildcard listeners are reached through
 * loopback; any concrete address is used as printed.
 */
export function probeHostFor(address) {
  const value = normalizeAddress(address)
  if (value === '0.0.0.0' || value === '*' || value === 'localhost') return '127.0.0.1'
  if (value === '::') return '::1'
  return value
}

/** Index a process list by pid. */
export function indexProcesses(procs) {
  const map = new Map()
  for (const proc of procs ?? []) {
    if (proc && proc.pid > 0) map.set(proc.pid, proc)
  }
  return map
}

/**
 * The pid itself and its ancestors, nearest first. Stops at a missing parent
 * or a cycle; Windows keeps a dead parent's pid in ParentProcessId, so a
 * missing parent simply ends the walk.
 */
export function ancestorChain(pid, procs, maxDepth = 64) {
  const chain = []
  const seen = new Set()
  let current = pid
  while (Number.isInteger(current) && current > 0 && !seen.has(current) && chain.length < maxDepth) {
    seen.add(current)
    chain.push(current)
    const proc = procs.get(current)
    if (!proc) break
    current = proc.ppid
  }
  return chain
}

/** True when `pid` is `rootPid` or one of its descendants. */
export function isDescendantOf(pid, rootPid, procs) {
  if (!Number.isInteger(pid) || !Number.isInteger(rootPid)) return false
  return ancestorChain(pid, procs).includes(rootPid)
}

function firstToken(text) {
  const match = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(String(text ?? ''))
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : ''
}

/** Final path segment for either slash style. */
export function basename(text) {
  const value = String(text ?? '').replace(/[\\/]+$/, '')
  const at = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  return at >= 0 ? value.slice(at + 1) : value
}

/** Collapse runs of whitespace so shell quoting differences do not break matching. */
export function normalizeSpace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

/** Undo the common command-line quoting layers a shell puts around a label. */
function unescapeQuotes(text) {
  return text.replace(/\\"/g, '"').replace(/\^"/g, '"').replace(/"/g, '')
}

/**
 * Whether a running process looks like it was started for `label`.
 *
 * The label is the full command text of a background job. A shell started for
 * that job normally carries it verbatim in its command line; on Windows the
 * quoting may differ, so a quote-insensitive comparison is tried as well. For
 * multi-line scripts each non-trivial line is also tried on its own, because
 * the outer shell may receive the script as one argument but some launchers
 * flatten it.
 */
export function commandMatches(cmd, label) {
  const command = normalizeSpace(cmd)
  const wanted = normalizeSpace(label)
  if (!command || !wanted) return false
  const candidates = new Set([wanted])
  for (const line of String(label ?? '').split(/\r?\n/)) {
    const normalized = normalizeSpace(line)
    if (normalized.length >= 6) candidates.add(normalized)
  }
  const plainCommand = unescapeQuotes(command)
  for (const candidate of candidates) {
    if (!candidate.includes(' ')) {
      // A single token (for example "vite") must stand on its own: it may not
      // hide inside a longer file name such as vite.exe or vite.js.
      const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const token = new RegExp(`(^|[\\s/\\\\"'\`=;])${escaped}($|[\\s/\\\\"'\`;])`)
      if (token.test(plainCommand)) return true
      continue
    }
    if (candidate.length >= 4 && command.includes(candidate)) return true
    if (candidate.length >= 4 && command.includes(unescapeQuotes(candidate))) return true
    if (plainCommand.includes(unescapeQuotes(candidate))) return true
  }
  return false
}

/**
 * Pick a readable service name out of a command line. Falls back to the
 * leading executable name, then to a short prefix of the command.
 */
export function deriveName(label) {
  let line = String(label ?? '').split(/\r?\n/).map(part => part.trim()).find(Boolean) ?? ''
  line = line.replace(/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '')
  line = line.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, '')
  line = line.replace(/^\(?\s*(?:source|\.)\s+\S+\s*(?:&&|;)\s*/, '')
  if (line === '') return 'service'

  const packageManager = /^(npm|pnpm|yarn|bun)\s+(run\s+)?([A-Za-z0-9:@._-]+)/.exec(line)
  const exec = /^(?:npx|pnpx|bunx)\s+(@?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)/.exec(line)
  const python = /^(?:python[0-9.]*|py)\s+-m\s+([A-Za-z0-9_.]+)/.exec(line)
  if (packageManager) return `${packageManager[1]} ${packageManager[2] ?? ''}${packageManager[3]}`
  if (exec) return `npx ${exec[1]}`
  if (python) return `python ${python[1]}`

  const first = firstToken(line)
  if (!first) return line.slice(0, 32)
  const base = basename(first)
  if (/^(node|node\.exe|deno|deno\.exe|bun|bun\.exe|tsx|ts-node)$/i.test(base)) {
    // Drop the executable token itself, including its surrounding quotes.
    const rest = line.replace(/^(?:"[^"]*"|'[^']*'|\S+)/, '').trim()
    const raw = [...rest.matchAll(/"[^"]*"|'[^']*'|\S+/g)].map(match => match[0].replace(/^["']|["']$/g, ''))
    const args = raw.filter(Boolean)
    const looksLikeOption = (token) => token.startsWith('-') || /^[A-Z_][A-Z0-9_]*=/.test(token)
    let script = ''
    for (let i = 0; i < args.length; i++) {
      const token = args[i]
      if (looksLikeOption(token)) {
        if (/^(-e|--eval|-p|--print|-c|--check)$/.test(token)) break
        // Options such as --require or --import take a value.
        if (/^--(require|import|loader|env-file)$/.test(token)) i++
        continue
      }
      script = token
      break
    }
    if (script && script !== '-') return `${base.replace(/\.exe$/i, '')} ${basename(script)}`
  }
  if (base.length > 48) return `${base.slice(0, 46)}…`
  return base
}

/** Mask credential-looking fragments before a command is shown or sent to the browser. */
export function redactCommand(value) {
  let text = String(value ?? '')
  // URL userinfo: scheme://user:password@host
  text = text.replace(/\b(https?|ftp|redis|rediss|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|amqp|amqps|wss?):\/\/([^/\s:@]+):([^/\s@]+)@/gi, '$1://$2:***@')
  // Authorization headers / assignments, with their scheme kept in the log.
  text = text.replace(/((?:proxy-)?authorization\s*[:=]\s*)(?:bearer\s+|basic\s+|token\s+)?[^\s"'&;]+/gi, '$1***')
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/g, '$1***')
  // NAME=value / name: value for credential-looking names.
  text = text.replace(/((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)[A-Za-z0-9_-]*\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi, '$1***')
  // --password value / --token=value style flags.
  text = text.replace(/(--(?:password|passwd|token|secret|api-key|apikey)\b)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1=***')
  // Well-known key prefixes that need no name to be recognized.
  text = text.replace(/\b(?:sk|ghp|gho|github_pat|xox[abp])[-_][A-Za-z0-9_]{12,}\b/g, '***')
  return text
}
