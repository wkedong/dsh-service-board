/**
 * Read the interactive terminals shown in the right sidebar.
 *
 * Those terminals belong to `ctx.terminalController`, not to the Agent
 * terminal tool registry (`ctx.terminals`). Its public `list(sessionId)`
 * returns `WebTerminalInfo`, which has no process id, so the pid is read from
 * the live terminal objects the controller retains for the Host lifetime:
 *
 *   terminalController.owners            Map<SessionId, OwnedSession>
 *     OwnedSession.terminals             Map<WebTerminalId, BrowserTerminal>
 *       BrowserTerminal.info             WebTerminalInfo (title, shell, cwd, state, origin, control)
 *       BrowserTerminal.pid              number (getter over the PTY handle)
 *
 * The pid getter can yield 0 on Windows: the local subprocess provider freezes
 * node-pty's pre-connect pid (0) into its readonly handle, while the resolved
 * pid only appears later on the live terminal object (`handle.terminal._pid`
 * or `handle.terminal._agent._innerPid`). `resolveTerminalPid` reads those as
 * a fallback.
 *
 * These are runtime fields of the shipped `@deepseek-ai/dsh-api-terminal-controller`
 * 0.3.x, not a public contract. Every access is guarded; if a DSH upgrade
 * reshapes them the collector reports a diagnostic and the rest of the board
 * keeps working. No terminal is created, attached, written to or closed here.
 */

/**
 * Resolve the OS pid of one live browser terminal.
 *
 * `terminal.pid` walks `handle.pid`, and the local subprocess provider freezes
 * node-pty's initial pid (0) into its readonly handle field on Windows: the
 * ConPTY client pid only becomes known after the asynchronous connect step,
 * so the frozen value never updates. The live node-pty terminal object under
 * `handle.terminal` does carry the resolved pid (`_pid`, refreshed when the
 * output pipe connects, or `_agent._innerPid`), so read those as a fallback.
 * All accesses are guarded; any failure just yields no pid and the terminal
 * is skipped.
 */
function resolveTerminalPid(terminal) {
  const direct = terminal?.pid
  if (Number.isInteger(direct) && direct > 0) return direct
  for (const path of ['handle.terminal._pid', 'handle.terminal._agent._innerPid']) {
    try {
      let value = terminal
      for (const key of path.split('.')) value = value?.[key]
      if (Number.isInteger(value) && value > 0) return value
    } catch {
      // A terminal that closed between iteration and read has no pid any more.
    }
  }
  return undefined
}

/** @typedef {{ owner: string, sessionId: string, name: string, type: string, pid: number, status: { kind: 'running' }, control?: string, origin?: string, cwd?: string }} WebTerminalRow */

/**
 * @param {unknown} controller - the Host `terminalController` service, when mounted
 * @returns {{ terminals: WebTerminalRow[], errors: string[] }}
 */
export function collectWebTerminals(controller) {
  const terminals = []
  const errors = []
  if (!controller || typeof controller !== 'object') return { terminals, errors }
  const owners = controller.owners
  if (!(owners instanceof Map)) {
    errors.push('右侧栏终端：terminalController 没有暴露预期的运行时终端表，当前版本暂无法采集')
    return { terminals, errors }
  }
  for (const [rawSessionId, owned] of owners) {
    let table
    try {
      table = owned && owned.terminals
    } catch {
      continue
    }
    if (!(table instanceof Map)) continue
    for (const terminal of table.values()) {
      try {
        const info = terminal && terminal.info
        if (!info || info.state !== 'running') continue
        const pid = resolveTerminalPid(terminal)
        if (pid === undefined) continue
        const shell = info.shell && typeof info.shell === 'object' ? info.shell : {}
        const rawTitle = typeof info.title === 'string' ? info.title.trim() : ''
        const name = rawTitle !== '' ? rawTitle.slice(0, 120) : (typeof shell.name === 'string' && shell.name !== '' ? shell.name : '终端')
        terminals.push({
          owner: String(rawSessionId),
          sessionId: String(info.id ?? ''),
          name,
          type: typeof shell.name === 'string' && shell.name !== '' ? shell.name : 'shell',
          pid,
          status: { kind: 'running' },
          control: info.control === 'user' || info.control === 'agent' ? info.control : undefined,
          origin: info.origin === 'user' || info.origin === 'agent' ? info.origin : undefined,
          cwd: typeof info.cwd === 'string' && info.cwd !== '' ? info.cwd : undefined,
        })
      } catch {
        // A terminal that closed between iteration and read simply has no pid any more.
      }
    }
  }
  return { terminals, errors }
}
