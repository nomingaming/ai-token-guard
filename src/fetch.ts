import { analyzeRequest } from './analyze.js'
import type { GuardOptions, GuardReport } from './types.js'

export type GuardFetchOptions = GuardOptions & {
  fetch?: typeof fetch
  blockOnOver?: boolean
  /** Skip inspection above this UTF-8 byte length. Defaults to 2 MiB. */
  maxInspectBytes?: number
  /** Runs before dispatch. Throwing or rejecting also stops the request. */
  onReport: (report: GuardReport) => void
}

async function readClone(request: Request, limit: number, signal: AbortSignal) {
  if (!request.body || request.bodyUsed || Number(request.headers.get('content-length')) > limit)
    return
  const reader = request.clone().body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder('utf-8', { fatal: true })
  // A tee cancellation may wait for fetch to drain the original body.
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    let text = ''
    while (true) {
      const { value, done } = await reader.read()
      if (signal.aborted) return
      if (done) return text + decoder.decode()
      limit -= value.byteLength
      if (limit < 0) return
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

async function inspect(
  limit: number,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<object | undefined> {
  const request = typeof input === 'object' && 'clone' in input ? input : undefined
  if ((init?.method ?? request?.method)?.toUpperCase() !== 'POST') return
  const signal = init?.signal ?? request?.signal
  if (signal?.aborted) return
  try {
    const type = new Headers(init?.headers ?? request?.headers).get('content-type')
    if (!type || !/^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json\s*(?:;|$)/i.test(type)) return
    let body = init?.body
    if (body == null && request) {
      body = await readClone(request, limit, signal ?? request.signal)
    } else if (ArrayBuffer.isView(body) || body instanceof ArrayBuffer) {
      if (body.byteLength > limit) return
      body = new TextDecoder('utf-8', { fatal: true }).decode(body)
    } else if (typeof body === 'string') {
      if (body.length > limit || new TextEncoder().encode(body).length > limit) return
    }
    if (typeof body !== 'string') return
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed
  } catch {
    // Leave unreadable headers and bodies to the configured transport.
  }
}

/** Inspect JSON object POSTs. Unsupported or oversized requests pass through unchecked. */
export function guardFetch({
  fetch: send = globalThis.fetch.bind(globalThis),
  onReport,
  blockOnOver = false,
  maxInspectBytes = 2 * 1024 * 1024,
  ...options
}: GuardFetchOptions): typeof fetch {
  if (!Number.isSafeInteger(maxInspectBytes) || maxInspectBytes <= 0) {
    throw new RangeError('maxInspectBytes must be a positive safe integer.')
  }
  return async (...args) => {
    const payload = await inspect(maxInspectBytes, ...args)
    if (payload) {
      const report = analyzeRequest(payload, options)
      const blocked = blockOnOver && report.remainingTokens < 0
      await onReport(report)
      if (blocked) throw new Error('Estimated token usage exceeds the request budget.')
    }
    return send(...args)
  }
}
