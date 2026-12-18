/**
 * Service board — browser half.
 *
 * A global main panel that lists the services reported by the Host half,
 * grouped by workspace. It depends only on the slot service and React; every
 * style is local to this module and every colour comes from a host theme token.
 */
window.__ModuleLoader__.load({
  id: 'dsh-service-board',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const POLL_MS = 2000

    // Resolve against the page base so a Host served behind a path prefix
    // (for example https://host/ui/) reaches its own routes, not the origin root.
    function apiUrl(path) {
      return new URL(`service-board/api/${path}`, document.baseURI).toString()
    }

    const CSS = `
.dsb-page { height: 100%; overflow: auto; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.55; }
.dsb-inner { max-width: 1040px; margin: 0 auto; padding: 28px clamp(24px, 4vw, 48px) 56px; box-sizing: border-box; }
.dsb-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.dsb-heading h1 { margin: 0; font-size: 20px; line-height: 28px; font-weight: 500; }
.dsb-sub { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.dsb-actions { display: flex; align-items: center; gap: 8px; }
.dsb-btn { height: 32px; padding: 0 12px; border-radius: var(--dsw-radius-md, 8px); border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; }
.dsb-btn:hover { background: var(--dsw-alias-bg-layer-2); }
.dsb-btn:disabled { opacity: 0.55; cursor: default; }
.dsb-btn:focus-visible, .dsb-rowtoggle:focus-visible, .dsb-expand:focus-visible, .dsb-port:focus-visible, .dsb-search:focus-visible, .dsb-seg button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsb-btn-danger { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l2)); }
.dsb-stats { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
.dsb-stat { display: flex; align-items: baseline; gap: 8px; padding: 8px 14px; min-width: 92px; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1); }
.dsb-stat b { font-size: 20px; line-height: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
.dsb-stat span { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsb-stat-ok b { color: var(--dsw-alias-state-success-primary); }
.dsb-stat-warn b { color: var(--dsw-alias-state-warn-primary); }
.dsb-stat-err b { color: var(--dsw-alias-state-error-primary); }
.dsb-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 16px; }
.dsb-search { flex: 1 1 220px; max-width: 320px; height: 34px; box-sizing: border-box; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.dsb-search::placeholder { color: var(--dsw-alias-label-secondary); }
.dsb-seg { display: inline-flex; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px); overflow: hidden; background: var(--dsw-alias-bg-layer-1); }
.dsb-seg button { height: 32px; padding: 0 12px; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; cursor: pointer; }
.dsb-seg button[aria-pressed='true'] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsb-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none; }
.dsb-check input { accent-color: var(--dsw-alias-brand-primary); margin: 0; }
.dsb-banner { margin-top: 14px; padding: 8px 12px; border-radius: var(--dsw-radius-md, 8px); font-size: 13px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.dsb-banner-err { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.dsb-toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 50; max-width: min(520px, calc(100vw - 48px)); box-sizing: border-box; padding: 8px 16px; border-radius: var(--dsw-radius-md, 8px); font-size: 13px; line-height: 20px; text-align: center; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent); overflow-wrap: anywhere; }
.dsb-group { margin-top: 24px; }
.dsb-grouphead { display: flex; align-items: baseline; gap: 10px; margin-bottom: 8px; min-width: 0; }
.dsb-grouphead h2 { margin: 0; font-size: 14px; font-weight: 600; line-height: 22px; white-space: nowrap; }
.dsb-grouppath { flex: 1 1 auto; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsb-groupcount { color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
.dsb-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.dsb-row + .dsb-row { border-top: 1px solid var(--dsw-alias-border-l1); }
.dsb-rowhead { display: flex; align-items: center; gap: 10px; width: 100%; box-sizing: border-box; padding: 10px 14px; }
.dsb-rowhead:hover { background: var(--dsw-alias-bg-layer-2); }
.dsb-rowtoggle { flex: 0 1 auto; display: inline-flex; align-items: center; gap: 10px; min-width: 0; max-width: 46%; padding: 2px 0; border: 0; border-radius: 4px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dsb-expand { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
.dsb-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.dsb-dot-ok { background: var(--dsw-alias-state-success-primary); }
.dsb-dot-warn { background: var(--dsw-alias-state-warn-primary); }
.dsb-dot-err { background: var(--dsw-alias-state-error-primary); }
.dsb-dot-busy { background: var(--dsw-alias-brand-primary); }
.dsb-name { flex: 0 1 auto; min-width: 0; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsb-ports { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.dsb-port { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 6px; border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color: var(--dsw-alias-brand-primary); font: 12px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-decoration: none; cursor: pointer; }
a.dsb-port:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
.dsb-port-dead { border-color: var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); }
.dsb-rowspacer { flex: 1 1 auto; min-width: 0; }
.dsb-meta { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dsb-badge { flex: none; display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 12px; white-space: nowrap; background: color-mix(in srgb, var(--dsw-alias-state-idle-primary) 12%, transparent); color: var(--dsw-alias-label-secondary); }
.dsb-badge-ok { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent); color: var(--dsw-alias-label-primary); }
.dsb-badge-warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent); color: var(--dsw-alias-label-primary); }
.dsb-badge-err { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-label-primary); }
.dsb-badge-busy { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); color: var(--dsw-alias-label-primary); }
.dsb-chev { flex: none; width: 14px; height: 14px; color: var(--dsw-alias-label-secondary); transition: transform 120ms ease; }
.dsb-chev-open { transform: rotate(90deg); }
.dsb-details { padding: 2px 14px 14px 32px; display: flex; flex-direction: column; gap: 10px; }
.dsb-kv { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 3px 18px; font-size: 12px; }
.dsb-kv div { min-width: 0; overflow-wrap: anywhere; }
.dsb-kv span { color: var(--dsw-alias-label-secondary); margin-right: 6px; }
.dsb-kv code, .dsb-cmd { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.dsb-cmd { margin: 0; padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 168px; overflow: auto; }
.dsb-probes { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsb-detailactions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsb-hint { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsb-confirm { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 2px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 8px); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.dsb-confirmtext { flex: 1 1 220px; min-width: 0; font-size: 12px; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); }
.dsb-loghead { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsb-loghead .dsb-hint { flex: 1 1 auto; min-width: 120px; }
.dsb-logwrap { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2); }
.dsb-log { margin: 0; padding: 10px 12px; max-height: 240px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-label-primary); }
.dsb-logline { display: block; }
.dsb-logline-err { color: var(--dsw-alias-state-error-primary); }
.dsb-logline-warn { color: var(--dsw-alias-state-warn-primary); }
.dsb-log-full .dsb-log { max-height: 60vh; }
.dsb-log-empty { padding: 18px 12px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsb-logerr { padding: 8px 12px; font-size: 12px; color: var(--dsw-alias-state-error-primary); border-top: 1px solid var(--dsw-alias-border-l1); }
.dsb-empty { margin-top: 28px; padding: 44px 24px; text-align: center; border: 1px dashed var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 10px); color: var(--dsw-alias-label-secondary); }
.dsb-empty h2 { margin: 0 0 6px; font-size: 15px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsb-empty p { margin: 4px 0; font-size: 13px; }
.dsb-loading { padding: 48px 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.dsb-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
@media (max-width: 720px) {
  .dsb-meta { display: none; }
  .dsb-rowtoggle { max-width: 56%; }
  .dsb-details { padding-left: 14px; }
}
`

    const STATUS = {
      running: { label: '运行中', tone: 'ok' },
      stopping: { label: '停止中', tone: 'warn' },
      probing: { label: '检测中', tone: 'busy' },
      degraded: { label: '响应异常', tone: 'warn' },
      unreachable: { label: '端口不可达', tone: 'err' },
      orphan: { label: '孤儿进程', tone: 'warn' },
      completed: { label: '已结束', tone: 'idle' },
      killed: { label: '已停止', tone: 'idle' },
      failed: { label: '失败', tone: 'err' },
      exited: { label: '已退出', tone: 'idle' },
      starting: { label: '启动中', tone: 'warn' },
      unknown: { label: '未知', tone: 'idle' },
    }

    const ACTIVE = new Set(['running', 'stopping', 'probing', 'degraded', 'unreachable', 'orphan'])
    const RANK = { running: 0, stopping: 1, probing: 2, degraded: 3, unreachable: 4, orphan: 5, failed: 6, killed: 7, completed: 8 }

    function statusInfo(service) {
      if (service.ports.length === 0 && (service.rawStatus === 'running' || service.rawStatus === 'stopping')) {
        return { label: service.rawStatus === 'running' ? '运行中 · 无端口' : '停止中', tone: service.rawStatus === 'running' ? 'busy' : 'warn' }
      }
      const info = STATUS[service.status] || STATUS.unknown
      return { label: info.label, tone: info.tone, badge: info.tone !== 'idle' }
    }

    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
      const seconds = Math.floor(ms / 1000)
      if (seconds < 60) return `${seconds} 秒`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`
      return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`
    }

    function formatClock(epoch) {
      if (!epoch) return ''
      try {
        return new Date(epoch).toLocaleTimeString('zh-CN', { hour12: false })
      } catch {
        return ''
      }
    }

    function formatDateTime(epoch) {
      if (!epoch) return ''
      try {
        return new Date(epoch).toLocaleString('zh-CN', { hour12: false })
      } catch {
        return ''
      }
    }

    function shortSession(sessionId) {
      const value = String(sessionId ?? '')
      return value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
    }

    function Chevron({ open }) {
      return h('svg', { className: `dsb-chev${open ? ' dsb-chev-open' : ''}`, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M6 3.5L10.5 8 6 12.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function statusSummary(service) {
      return service.rawStatus === 'running' || service.rawStatus === 'stopping'
    }

    function terminalSourceLabel(service) {
      const title = service.terminalName ? `「${service.terminalName}」` : ''
      if (service.terminalChannel === 'sidebar') {
        const opener = service.terminalOrigin === 'agent' ? 'Agent 打开' : '用户打开'
        const control = service.terminalControl === 'user'
          ? ' · 你正在输入'
          : service.terminalControl === 'agent' ? ' · Agent 输入' : ''
        return `右侧栏终端${title} · ${opener}${control}`
      }
      const shell = service.terminalType ? ` · ${service.terminalType}` : ''
      const control = service.terminalControl === 'user' ? ' · 用户接管' : ''
      return `Agent 终端${title}${shell}${control}`
    }

    async function callSnapshot(fresh) {
      const response = await fetch(apiUrl(`snapshot${fresh ? '?fresh=1' : ''}`), { credentials: 'same-origin', cache: 'no-store' })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.ok || !payload || payload.ok !== true) throw new Error((payload && payload.error) || `HTTP ${response.status}`)
      return payload
    }

    async function callLog(id, cursor, lines) {
      const response = await fetch(apiUrl('log'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, cursor, lines }),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.ok || !payload || payload.ok !== true) throw new Error((payload && payload.error) || `HTTP ${response.status}`)
      return payload
    }

    function ServiceBoard() {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [query, setQuery] = useState('')
      const [filter, setFilter] = useState('all')
      const [showTasks, setShowTasks] = useState(false)
      const [expanded, setExpanded] = useState(() => new Set())
      const [stoppingId, setStoppingId] = useState(null)
      const [notice, setNotice] = useState(null)
      const [logs, setLogs] = useState(() => new Map())
      const [pendingStop, setPendingStop] = useState(null)
      const [autoLog, setAutoLog] = useState(true)
      const [logFull, setLogFull] = useState(() => new Set())
      const logNodes = useRef(new Map())
      const [, setTick] = useState(0)

      const services = data ? data.services : []
      const workspaceOrder = data ? data.workspaces : []
      const mayCapability = (name) => data ? data.capabilities?.[name] !== false : true
      const mayLog = mayCapability('log')
      const servicesRef = useRef(services)
      servicesRef.current = services
      const logsRef = useRef(logs)
      logsRef.current = logs

      useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const next = await callSnapshot(false)
            if (!alive) return
            setData(next)
            setError(null)
          } catch (failure) {
            if (alive) setError(String(failure?.message || failure))
          }
        }
        void load()
        const timer = setInterval(() => {
          if (!document.hidden) void load()
        }, POLL_MS)
        const onVisible = () => {
          if (!document.hidden) void load()
        }
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          alive = false
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, [])

      useEffect(() => {
        const timer = setInterval(() => setTick(value => value + 1), 1000)
        return () => clearInterval(timer)
      }, [])

      useEffect(() => {
        if (!notice) return undefined
        const timer = setTimeout(() => setNotice(null), 3200)
        return () => clearTimeout(timer)
      }, [notice])

      const refresh = useCallback(async () => {
        setBusy(true)
        try {
          const next = await callSnapshot(true)
          setData(next)
          setError(null)
        } catch (failure) {
          setError(String(failure?.message || failure))
        } finally {
          setBusy(false)
        }
      }, [])

      const toggle = useCallback((id) => {
        setExpanded(previous => {
          const next = new Set(previous)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      }, [])

      const loadLog = useCallback(async (id, cursor = 0, lines) => {
        setLogs(previous => {
          const next = new Map(previous)
          next.set(id, { loading: true, error: null, ...(previous.get(id) ?? {}) })
          return next
        })
        try {
          const result = await callLog(id, cursor, lines)
          setLogs(previous => {
            const next = new Map(previous)
            next.set(id, {
              loading: false, error: null,
              text: result.text ?? '', kind: result.kind,
              cursor: result.cursor ?? 0, truncated: result.truncated === true,
              lossy: result.lossy === true, at: Date.now(),
            })
            return next
          })
        } catch (failure) {
          setLogs(previous => {
            const next = new Map(previous)
            next.set(id, { ...(previous.get(id) ?? {}), loading: false, error: String(failure?.message || failure) })
            return next
          })
        }
      }, [])

      const copy = useCallback((text) => {
        const done = () => setNotice('已复制')
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, () => setNotice('复制失败，请手动选择文本'))
        } else {
          setNotice('当前环境不支持剪贴板')
        }
      }, [])

      // A native modal belongs to the window, not to the page: in the desktop
      // app it takes keyboard focus and does not give it back to the composer.
      // Confirm in the row itself instead.
      const askStop = useCallback((service) => setPendingStop(service.id), [])

      const confirmStop = useCallback(async (service) => {
        setPendingStop(null)
        setStoppingId(service.id)
        try {
          const response = await fetch(apiUrl('kill'), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: service.id }),
          })
          let payload
          try {
            payload = await response.json()
          } catch {
            throw new Error(`HTTP ${response.status}`)
          }
          if (!response.ok || !payload || payload.ok !== true) {
            const message = (payload && payload.error) || `HTTP ${response.status}`
            if (/disabled by configuration/i.test(message)) throw new Error('停止功能已被配置关闭（allowKill: false）')
            throw new Error(message)
          }
          setNotice(payload.outcome === 'requested' ? '已请求停止，等待任务收尾' : '任务已经结束')
          setTimeout(() => { void refresh() }, 500)
        } catch (failure) {
          setNotice(`停止失败：${String(failure?.message || failure)}`)
        } finally {
          setStoppingId(null)
        }
      }, [refresh])

      // Load the retained output when a row is first expanded, then refresh it
      // every 4 seconds while the page is visible. This is independent of the
      // 2-second snapshot poll; nothing is fetched for collapsed rows.
      useEffect(() => {
        if (!mayLog) return undefined
        const ids = [...expanded].filter(id => {
          const service = servicesRef.current.find(item => item.id === id)
          return service && (service.kind === 'job' || service.kind === 'terminal')
        })
        if (ids.length === 0) return undefined
        for (const id of ids) if (!logsRef.current.has(id)) void loadLog(id, 0)
        if (!autoLog) return undefined
        const timer = setInterval(() => {
          if (document.hidden) return
          for (const id of ids) void loadLog(id, 0)
        }, 4000)
        return () => clearInterval(timer)
      }, [expanded, autoLog, mayLog, loadLog])

      // Keep the log scrolled to the newest line unless the user scrolled up.
      useEffect(() => {
        for (const node of logNodes.current.values()) {
          if (node && node.dataset.dsbStick !== '0') node.scrollTop = node.scrollHeight
        }
      }, [logs])

      // Escape backs out one level: confirmation, full-screen log, then details.
      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (pendingStop) { setPendingStop(null); return }
          if (logFull.size) { setLogFull(new Set()); return }
          if (expanded.size) setExpanded(new Set())
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [pendingStop, logFull, expanded])

      const groups = useMemo(() => {
        const map = new Map()
        for (const workspace of workspaceOrder) {
          map.set(workspace.id, { id: workspace.id, title: workspace.title || workspace.path || workspace.id, path: workspace.path || '', rows: [] })
        }
        const unowned = { id: '__unowned__', title: '未归属工作区', path: '没有匹配到工作区记录的后台任务', rows: [] }
        const needle = query.trim().toLowerCase()
        const wsTitle = new Map(workspaceOrder.map(workspace => [workspace.id, `${workspace.title || ''} ${workspace.path || ''}`.toLowerCase()]))
        for (const service of services) {
          if (service.ports.length === 0 && !showTasks) continue
          if (filter === 'active' && !ACTIVE.has(service.status)) continue
          if (service.kind === 'job' && service.ports.length === 0 && service.status === 'orphan') continue
          if (needle) {
            const haystack = [
              service.name, service.command, service.jobId || '', service.sessionId || '', shortSession(service.sessionId), String(service.pid || ''),
              service.ports.map(port => `${port.port}`).join(' '), service.workspaceId ? (wsTitle.get(service.workspaceId) || '') : '',
            ].join(' ').toLowerCase()
            if (!haystack.includes(needle)) continue
          }
          const group = (service.workspaceId && map.get(service.workspaceId)) || unowned
          group.rows.push(service)
        }
        const result = []
        for (const group of map.values()) if (group.rows.length) result.push(group)
        if (unowned.rows.length) result.push(unowned)
        for (const group of result) {
          group.rows.sort((a, b) => {
            const rankA = RANK[a.status] ?? 9
            const rankB = RANK[b.status] ?? 9
            return rankA - rankB || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
          })
        }
        return result
      }, [services, workspaceOrder, query, filter, showTasks])

      const workspaceNames = useMemo(() => {
        const map = new Map()
        for (const workspace of workspaceOrder) map.set(workspace.id, workspace.title || workspace.path || workspace.id)
        return map
      }, [workspaceOrder])

      const stats = data ? data.stats : null
      const mayKill = mayCapability('kill')
      const now = Date.now()

      function renderPorts(service) {
        if (!service.ports.length) return h('span', { className: 'dsb-hint' }, '无监听端口')
        return h('span', { className: 'dsb-ports' }, service.ports.map((port) => {
          const dead = port.tcp === false
          const className = `dsb-port${dead ? ' dsb-port-dead' : ''}`
          const title = dead ? `端口 ${port.port} 当前不可连接` : (port.url ? `打开 ${port.url}` : `端口 ${port.port} · ${port.addresses.join(', ')}`)
          const content = `:${port.port}`
          if (!dead && port.url) {
            return h('a', {
              key: port.port, className, href: port.url, target: '_blank', rel: 'noreferrer noopener', title,
              onClick: (event) => event.stopPropagation(),
            }, content)
          }
          return h('span', { key: port.port, className, title }, content)
        }))
      }

      function renderDetails(service) {
        const wsTitle = service.workspaceId ? (workspaceNames.get(service.workspaceId) || service.workspaceId) : '未归属工作区'
        const fields = []
        fields.push(['来源', service.kind === 'job' ? `后台任务 ${service.jobId}` : service.kind === 'process' ? '本机进程 · 按工作区路径归属' : terminalSourceLabel(service)])
        if (service.sessionId) fields.push(['会话', shortSession(service.sessionId)])
        if (wsTitle) fields.push(['工作区', wsTitle])
        if (service.pid) fields.push(['进程', `PID ${service.pid}`])
        if (service.startedAt) fields.push(['启动于', formatDateTime(service.startedAt)])
        const live = statusSummary(service)
        if (live && service.uptimeMs !== null && service.uptimeMs !== undefined) fields.push(['已运行', formatDuration(Math.max(0, now - service.startedAt))])
        if (service.exitCode !== null && service.exitCode !== undefined) fields.push(['退出码', String(service.exitCode)])
        if (service.jobKind && service.jobKind !== 'bash') fields.push(['任务类型', service.jobKind])
        if (service.progress) fields.push(['进度', service.progress])
        if (service.detail) fields.push(['说明', service.detail])

        const probes = service.ports.map((port) => {
          let text = `:${port.port} ${port.addresses.join(' / ')}`
          if (port.tcp === true) {
            text += ' · TCP 可达'
            if (port.httpStatus) text += ` · HTTP ${port.httpStatus}`
            if (port.latencyMs !== null && port.latencyMs !== undefined) text += ` · ${port.latencyMs}ms`
          } else if (port.tcp === false) {
            text += ` · TCP 不可达${port.probeError ? `（${port.probeError}）` : ''}`
          } else {
            text += ' · 检测中'
          }
          if (!port.loopback) text += ' · 非回环地址，不提供打开链接'
          return h('span', { key: port.port }, text)
        })

        // Output log: loaded when the row is expanded, then refreshed on its own
        // 4-second cadence (see the effect above), not with the snapshot poll.
        const logState = logs.get(service.id)
        const liveLog = mayLog && (service.kind === 'job' || service.kind === 'terminal')
        const logBlock = liveLog
          ? renderLog(service.id, logState, () => { void loadLog(service.id, 0) })
          : null
        const confirmBlock = pendingStop === service.id ? h('div', { className: 'dsb-confirm' },
          h('span', { className: 'dsb-confirmtext' }, `停止后台任务「${service.name}」？任务会收到取消请求，由任务自身收尾。`),
          h('button', { type: 'button', className: 'dsb-btn', onClick: () => setPendingStop(null) }, '取消'),
          h('button', { type: 'button', className: 'dsb-btn dsb-btn-danger', onClick: () => { void confirmStop(service) } }, '确认停止'),
        ) : null

        return h('div', { className: 'dsb-details' },
          h('div', { className: 'dsb-kv' }, fields.map(([label, value]) => h('div', { key: label },
            h('span', null, label),
            h('code', { title: label === '会话' ? service.sessionId : undefined }, value),
          ))),
          service.ports.length > 0 ? h('div', { className: 'dsb-probes' }, probes) : null,
          service.command ? h('pre', { className: 'dsb-cmd', title: '命令文本已做凭据脱敏' }, service.command) : null,
          logBlock,
          confirmBlock,
          h('div', { className: 'dsb-detailactions' },
            service.ports.map(port => h('button', {
              key: `copy-${port.port}`, type: 'button', className: 'dsb-btn', title: '复制端口号', onClick: () => copy(String(port.port)),
            }, `复制端口 ${port.port}`)),
            mayKill && service.kind === 'job' && (service.rawStatus === 'running' || service.rawStatus === 'stopping') ? h('button', {
              type: 'button', className: 'dsb-btn dsb-btn-danger', disabled: stoppingId === service.id || service.rawStatus === 'stopping',
              onClick: () => askStop(service),
            }, stoppingId === service.id ? '正在请求…' : '停止任务') : null,
            !mayKill && service.kind === 'job' && (service.rawStatus === 'running' || service.rawStatus === 'stopping') ? h('span', { className: 'dsb-hint' }, '停止功能已关闭，当前为只读模式（allowKill: false）。') : null,
            service.kind === 'terminal' ? h('span', { className: 'dsb-hint' }, '终端里的进程请到对应终端里停止（Ctrl+C 或关闭终端）；这里只做观察。') : null,
            service.kind === 'process' ? h('span', { className: 'dsb-hint' }, '该进程按命令行里的工作区路径归属，不是 DSH 任务或终端；看板只做观察，停止请自行处理。') : null,
            service.kind === 'job' && service.status === 'orphan' ? h('span', { className: 'dsb-hint' }, '任务本身已结束，但它启动的子进程仍在监听端口。') : null,
          ),
        )
      }

      function logLines(text) {
        return String(text).split('\n').map((line, index) => {
          let className = 'dsb-logline'
          if (/\b(ERROR|FATAL|Exception)\b/.test(line)) className += ' dsb-logline-err'
          else if (/\bWARN\b/.test(line)) className += ' dsb-logline-warn'
          return h('span', { key: index, className }, `${line}\n`)
        })
      }

      function renderLog(serviceId, logState, reload) {
        const full = logFull.has(serviceId)
        const header = h('div', { className: 'dsb-loghead' },
          h('span', { className: 'dsb-hint' },
            logState?.loading ? '正在读取输出…' : '输出来自 DSH 已保留的缓冲（任务最多 256 KB，终端最多一屏滚动缓冲），不是完整历史文件。'),
          h('label', { className: 'dsb-check' },
            h('input', {
              type: 'checkbox', checked: autoLog,
              onChange: (event) => setAutoLog(event.target.checked),
            }),
            '自动刷新',
          ),
          h('button', {
            type: 'button', className: 'dsb-btn', title: full ? '还原日志高度' : '铺开日志',
            onClick: () => setLogFull(previous => {
              const next = new Set(previous)
              if (next.has(serviceId)) next.delete(serviceId)
              else next.add(serviceId)
              return next
            }),
          }, full ? '还原' : '全屏'),
          h('button', { type: 'button', className: 'dsb-btn', disabled: logState?.loading, onClick: reload }, '重新读取'),
        )
        if (logState?.error) {
          return h('div', { className: `dsb-logwrap${full ? ' dsb-log-full' : ''}` }, header, h('div', { className: 'dsb-logerr' }, `读取失败：${logState.error}`))
        }
        const text = logState?.text ?? ''
        if (!logState || (!logState.loading && text === '')) {
          return h('div', { className: `dsb-logwrap${full ? ' dsb-log-full' : ''}` }, header, h('div', { className: 'dsb-log-empty' }, '暂无保留的输出。'))
        }
        const marks = []
        if (logState.lossy) marks.push('头部已被覆盖丢弃')
        if (logState.truncated) marks.push('超出本次读取上限')
        const marksText = marks.length ? `${marks.join('；')}：\n` : ''
        return h('div', { className: `dsb-logwrap${full ? ' dsb-log-full' : ''}` },
          header,
          h('pre', {
            className: 'dsb-log', spellCheck: false,
            ref: (node) => {
              if (node) logNodes.current.set(serviceId, node)
              else logNodes.current.delete(serviceId)
            },
            onScroll: (event) => {
              const el = event.currentTarget
              el.dataset.dsbStick = el.scrollHeight - el.scrollTop - el.clientHeight < 60 ? '1' : '0'
            },
          }, logLines(`${marksText}${text}`)),
        )
      }

      function renderRow(service) {
        const info = statusInfo(service)
        const open = expanded.has(service.id)
        const live = statusSummary(service)
        const latency = service.ports.map(port => port.latencyMs).filter(value => typeof value === 'number')
        const metastring = []
        if (service.pid) metastring.push(`PID ${service.pid}`)
        if (live && service.startedAt) metastring.push(formatDuration(Math.max(0, now - service.startedAt)))
        if (latency.length) metastring.push(`${Math.min(...latency)}ms`)
        const badge = h('span', { className: `dsb-badge${info.tone !== 'idle' && info.tone !== 'busy' ? ` dsb-badge-${info.tone}` : ''}${info.tone === 'busy' ? ' dsb-badge-busy' : ''}` }, info.label)

        return h('div', { className: 'dsb-row', key: service.id },
          h('div', { className: 'dsb-rowhead' },
            h('button', {
              type: 'button', className: 'dsb-rowtoggle', 'aria-expanded': open,
              title: open ? '收起详情' : '展开详情', onClick: () => toggle(service.id),
            },
              h('span', { className: `dsb-dot dsb-dot-${info.tone}`, 'aria-hidden': true }),
              h('span', { className: 'dsb-name', title: service.name }, service.name),
            ),
            renderPorts(service),
            h('span', { className: 'dsb-rowspacer' }),
            metastring.length ? h('span', { className: 'dsb-meta' }, metastring.join(' · ')) : null,
            badge,
            h('button', {
              type: 'button', className: 'dsb-expand', 'aria-expanded': open,
              'aria-label': `${open ? '收起' : '展开'} ${service.name} 的详情`, title: open ? '收起详情' : '展开详情',
              onClick: () => toggle(service.id),
            }, h(Chevron, { open })),
          ),
          open ? renderDetails(service) : null,
        )
      }

      const visibleCount = groups.reduce((total, group) => total + group.rows.length, 0)
      const scannedAt = data && data.scan ? data.scan.at : 0
      const scanErrors = data && data.scan && Array.isArray(data.scan.errors) ? data.scan.errors : []
      const stale = data && data.scan && data.scan.stale

      return h('div', { className: 'dsb-page' },
        h('style', null, CSS),
        h('div', { className: 'dsb-inner' },
          h('div', { className: 'dsb-heading' },
            h('div', null,
              h('h1', null, '服务看板'),
              h('div', { className: 'dsb-sub' },
                data ? `${data.hostName || '本机'} · ${data.platform || ''} · 采集于 ${formatClock(scannedAt) || '—'}${stale ? '（上次成功采集）' : ''}` : '正在连接 Host…',
              ),
            ),
            h('div', { className: 'dsb-actions' },
              h('button', { type: 'button', className: 'dsb-btn', disabled: busy, onClick: () => { void refresh() } }, busy ? '刷新中…' : '刷新'),
            ),
          ),
          error ? h('div', { className: 'dsb-banner dsb-banner-err', role: 'status' },
            data ? `刷新失败，下面显示的是上一次结果：${error}` : `读取失败：${error}`,
            !data ? h('button', { type: 'button', className: 'dsb-btn', style: { marginLeft: '10px' }, onClick: () => { void refresh() } }, '重试') : null,
          ) : null,
          scanErrors.length > 0 ? h('div', { className: 'dsb-banner', role: 'status' },
            `采集警告：${scanErrors.join('；')}${stale ? '（端口信息可能不是最新）' : ''}`,
          ) : null,
          stats ? h('div', { className: 'dsb-stats' },
            h('div', { className: 'dsb-stat dsb-stat-ok' }, h('b', null, String(stats.running)), h('span', null, '运行中')),
            stats.stopping > 0 ? h('div', { className: 'dsb-stat dsb-stat-warn' }, h('b', null, String(stats.stopping)), h('span', null, '停止中')) : null,
            stats.probing > 0 ? h('div', { className: 'dsb-stat' }, h('b', null, String(stats.probing)), h('span', null, '检测中')) : null,
            h('div', { className: `dsb-stat${stats.degraded + stats.unreachable > 0 ? ' dsb-stat-warn' : ''}` }, h('b', null, String(stats.degraded + stats.unreachable)), h('span', null, '异常')),
            h('div', { className: `dsb-stat${stats.orphan > 0 ? ' dsb-stat-warn' : ''}` }, h('b', null, String(stats.orphan)), h('span', null, '孤儿进程')),
            h('div', { className: 'dsb-stat', title: '含已结束、已停止、失败' }, h('b', null, String(stats.stopped)), h('span', null, '已结束')),
            stats.tasks > 0 ? h('div', { className: 'dsb-stat' }, h('b', null, String(stats.tasks)), h('span', null, '无端口任务')) : null,
          ) : null,
          h('div', { className: 'dsb-toolbar' },
            h('input', {
              className: 'dsb-search', type: 'search', value: query, placeholder: '搜索名称、命令、端口、会话…', 'aria-label': '搜索服务',
              onChange: (event) => setQuery(event.target.value),
            }),
            h('div', { className: 'dsb-seg', role: 'group', 'aria-label': '状态筛选' },
              h('button', { type: 'button', 'aria-pressed': filter === 'all', onClick: () => setFilter('all') }, '全部'),
              h('button', { type: 'button', 'aria-pressed': filter === 'active', onClick: () => setFilter('active') }, '仅活跃'),
            ),
            h('label', { className: 'dsb-check' },
              h('input', { type: 'checkbox', checked: showTasks, onChange: (event) => setShowTasks(event.target.checked) }),
              '显示无端口的后台任务',
            ),
          ),
          !data && !error ? h('div', { className: 'dsb-loading' }, '正在读取本机后台服务…') : null,
          data && groups.length === 0 ? h('div', { className: 'dsb-empty' },
            h('h2', null, services.length === 0 ? '当前没有后台服务或任务' : '没有符合当前筛选条件的服务'),
            h('p', null, services.length === 0
              ? '在会话里以后台方式启动服务，让 Agent 在终端里起服务，或者在右侧栏终端里手动起服务：只要有监听端口，就会出现在这里，并按所属工作区分组。'
              : '可以清空搜索词、切回“全部”，或勾选“显示无端口的后台任务”。'),
            services.length === 0 ? h('p', null, '只统计当前 DSH 窗口启动的进程；其他 DSH 进程或系统服务不会出现。') : null,
          ) : null,
          data && groups.length > 0 ? h('div', { 'aria-label': '服务列表' },
            groups.map(group => h('section', { className: 'dsb-group', key: group.id },
              h('div', { className: 'dsb-grouphead' },
                h('h2', null, group.title),
                h('span', { className: 'dsb-grouppath', title: group.path }, group.path),
                h('span', { className: 'dsb-groupcount' }, `${group.rows.length} 项`),
              ),
              h('div', { className: 'dsb-card' }, group.rows.map(renderRow)),
            )),
            visibleCount === 0 ? null : h('div', { className: 'dsb-hint', style: { marginTop: '18px' } },
              '状态取自 DSH 的任务记录与端口实测。端口发现只覆盖本机进程树；无法归属到任务或终端的监听端口不会列出。',
            ),
          ) : null,
        ),
        notice ? h('div', { className: 'dsb-toast', role: 'status' }, notice) : null,
      )
    }

    function BoardIcon({ size = 16 }) {
      const edge = typeof size === 'number' ? size : 16
      const maskId = 'dsb-panel-icon-holes'
      // The status holes are cut out with a mask so the sidebar background,
      // whatever colour the theme gives it, shows through them.
      return h('svg', { width: edge, height: edge, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('defs', null, h('mask', { id: maskId },
          h('rect', { x: 0, y: 0, width: 16, height: 16, fill: '#fff' }),
          h('circle', { cx: 4.3, cy: 3.75, r: 0.8, fill: '#000' }),
          h('circle', { cx: 4.3, cy: 8, r: 0.8, fill: '#000' }),
          h('circle', { cx: 4.3, cy: 12.25, r: 0.8, fill: '#000' }),
        )),
        h('g', { mask: `url(#${maskId})` },
          h('rect', { x: 1.8, y: 2.2, width: 12.4, height: 3.1, rx: 1, fill: 'currentColor' }),
          h('rect', { x: 1.8, y: 6.45, width: 12.4, height: 3.1, rx: 1, fill: 'currentColor', opacity: 0.8 }),
          h('rect', { x: 1.8, y: 10.7, width: 12.4, height: 3.1, rx: 1, fill: 'currentColor', opacity: 0.6 }),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'service-board' }, ServiceBoard))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'service-board', order: 30, label: () => '服务',
        }, BoardIcon))
      },
    }
  },
})
