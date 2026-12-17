/**
 * Log views for the service board details panel.
 *
 * Three sources, one response shape:
 * - background jobs expose a bounded byte ring (`ctx.jobs.readAt`, which never
 *   moves the model's consuming cursor);
 * - Agent PTY terminals expose a newest-relative scrollback page
 *   (`ctx.terminals.read`);
 * - right-sidebar terminals expose a rendered screen page
 *   (`terminalController.readScreen`, which includes terminals the person
 *   opened).
 *
 * The builders here only reshape what those services already retain; they
 * never fetch more than the caller asked for and never touch the terminal.
 */

/** Default response cap for one log fetch, in UTF-8 bytes. */
export const LOG_CAP_BYTES = 64 * 1024

const LOSS_MARK = '…[此处之前的输出已超出保留范围]…\n'

function tailCap(text, capBytes) {
  if (capBytes <= 0 || Buffer.byteLength(text, 'utf8') <= capBytes) return { text, truncated: false }
  let sliced = text
  while (sliced.length > 0 && Buffer.byteLength(sliced, 'utf8') > capBytes) sliced = sliced.slice(1)
  // Restart at a line boundary so the visible tail stays readable.
  const newline = sliced.indexOf('\n')
  if (newline >= 0 && newline < sliced.length - 1) sliced = sliced.slice(newline + 1)
  return { text: LOSS_MARK + sliced, truncated: true }
}

/**
 * Flatten one `jobs.readAt` result into a log page.
 * @param {{ chunks?: Array<{ at?: number, text?: string, gapBefore?: true }>, next?: number, lossy?: boolean }} read
 * @param {number} capBytes - keep the newest bytes when the page exceeds this
 * @returns {{ text: string, cursor: number, truncated: boolean, lossy: boolean }}
 */
export function buildJobLog(read, capBytes = LOG_CAP_BYTES) {
  const chunks = Array.isArray(read?.chunks) ? read.chunks : []
  const parts = []
  for (const chunk of chunks) {
    if (typeof chunk?.text !== 'string' || chunk.text === '') continue
    if (chunk.gapBefore === true && parts.length > 0) parts.push(LOSS_MARK)
    parts.push(chunk.text)
  }
  const tail = tailCap(parts.join(''), capBytes)
  return {
    text: tail.text,
    cursor: Number.isFinite(read?.next) ? read.next : 0,
    truncated: tail.truncated,
    lossy: read?.lossy === true,
  }
}

/**
 * Pass one rendered terminal page through with a unified shape.
 * @param {{ text?: string, totalLines?: number, lineBegin?: number, lineEnd?: number, truncated?: boolean }} page
 * @returns {{ text: string, totalLines: number, lineBegin: number, lineEnd: number, truncated: boolean }}
 */
export function buildTerminalLog(page) {
  return {
    text: typeof page?.text === 'string' ? page.text : '',
    totalLines: Number.isFinite(page?.totalLines) ? page.totalLines : 0,
    lineBegin: Number.isFinite(page?.lineBegin) ? page.lineBegin : 0,
    lineEnd: Number.isFinite(page?.lineEnd) ? page.lineEnd : 0,
    truncated: page?.truncated === true,
  }
}
