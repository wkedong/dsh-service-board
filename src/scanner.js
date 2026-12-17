/**
 * Read the local machine's listening TCP sockets and process table.
 *
 * The scanner is read-only. It uses the tool each platform already ships:
 * netstat and PowerShell on Windows, ps with ss on Linux, ps with lsof on
 * macOS. Callers receive fresh plain arrays; failures are reported per table
 * so a failed command never erases the previous good reading.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { normalizePowerShellProcs, parseLsof, parseNetstatWindows, parsePs, parseSs } from './parsers.js'

const execFileAsync = promisify(execFile)

const MAX_BUFFER = 8 * 1024 * 1024

async function defaultRun(file, args, options = {}) {
  const { stdout } = await execFileAsync(file, args, {
    timeout: options.timeout ?? 8000,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
    // Output encoding is forced to UTF-8 in the command itself; the locale
    // environment is left alone so a localized OS tool still uses its own words.
  })
  return stdout
}

function systemRoot() {
  return process.env.SystemRoot || process.env.windir || 'C:\\Windows'
}

function windowsExecutable(name) {
  const candidate = join(systemRoot(), 'System32', name)
  return existsSync(candidate) ? candidate : name
}

/** PowerShell 5.1 is present on every supported Windows; query it without a profile. */
const WINDOWS_PROCESS_SCRIPT = [
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;',
  'Get-CimInstance Win32_Process | ForEach-Object {',
  '  [pscustomobject]@{',
  '    pid=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId; name=$_.Name; cmd=$_.CommandLine;',
  '    start=$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } else { $null })',
  '  }',
  '} | ConvertTo-Json -Compress -Depth 3',
].join(' ')

function errorText(error) {
  const stderr = error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const message = error && error.message ? error.message : String(error)
  return stderr ? `${message}: ${stderr.slice(0, 160)}` : message.slice(0, 240)
}

/**
 * Create a scanner bound to one platform.
 * @param {{ platform?: string, run?: typeof defaultRun }} options
 */
export function createScanner({ platform = process.platform, run = defaultRun } = {}) {
  async function windows() {
    const out = { ports: [], procs: [], errors: [], portsOk: false, procsOk: false }
    try {
      const stdout = await run(windowsExecutable('netstat.exe'), ['-ano', '-p', 'TCP'], { timeout: 5000 })
      out.ports = parseNetstatWindows(stdout)
      out.portsOk = true
    } catch (error) {
      out.errors.push(`netstat: ${errorText(error)}`)
    }
    try {
      const ps = process.env.SystemRoot ? join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe'
      const stdout = await run(existsSync(ps) || ps === 'powershell.exe' ? ps : 'powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_PROCESS_SCRIPT,
      ], { timeout: 12000 })
      out.procs = normalizePowerShellProcs(stdout)
      out.procsOk = true
    } catch (error) {
      out.errors.push(`process list: ${errorText(error)}`)
    }
    return out
  }

  async function linux() {
    const out = { ports: [], procs: [], errors: [], portsOk: false, procsOk: false }
    try {
      const stdout = await run('ss', ['-ltnpH'], { timeout: 5000 })
      out.ports = parseSs(stdout)
      out.portsOk = true
    } catch (error) {
      out.errors.push(`ss: ${errorText(error)}`)
    }
    try {
      const stdout = await run('ps', ['-axww', '-o', 'pid=,ppid=,args='], { timeout: 5000 })
      out.procs = parsePs(stdout)
      out.procsOk = true
    } catch (error) {
      out.errors.push(`ps: ${errorText(error)}`)
    }
    return out
  }

  async function darwin() {
    const out = { ports: [], procs: [], errors: [], portsOk: false, procsOk: false }
    try {
      const stdout = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], { timeout: 8000 })
      out.ports = parseLsof(stdout)
      out.portsOk = true
    } catch (error) {
      // lsof exits 1 when nothing matches; only treat non-empty output as a reading.
      if (error && typeof error.stdout === 'string' && error.stdout.trim() !== '') {
        out.ports = parseLsof(error.stdout)
        out.portsOk = true
      } else {
        const empty = error && error.code === 1 && (error.stdout === '' || error.stdout == null)
        if (empty) out.portsOk = true
        else out.errors.push(`lsof: ${errorText(error)}`)
      }
    }
    try {
      const stdout = await run('ps', ['-axww', '-o', 'pid=,ppid=,args='], { timeout: 5000 })
      out.procs = parsePs(stdout)
      out.procsOk = true
    } catch (error) {
      out.errors.push(`ps: ${errorText(error)}`)
    }
    return out
  }

  return {
    platform,
    async scan() {
      if (platform === 'win32') return windows()
      if (platform === 'darwin') return darwin()
      if (platform === 'linux') return linux()
      return { ports: [], procs: [], errors: [`port scanning is not implemented for platform ${platform}`], portsOk: false, procsOk: false }
    },
  }
}
