import type { GuardOptions, GuardReport, GuardIssue, GuardField } from './types.js'
import { base64Bytes, estimate } from './estimate.js'
import { record, segments } from './segments.js'

const encoder = new TextEncoder()
const byteLength = (value: string) => encoder.encode(value).length

function integer(n: unknown, label: string, min = 0): number {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min)
    throw new RangeError(label + ' must be a safe integer >= ' + min)
  return n
}

export function analyzeRequest(input: unknown, options: GuardOptions): GuardReport {
  const contextWindow = integer(options.contextWindow, 'contextWindow', 1)
  if (!record(input)) throw new TypeError('Expected a JSON request object')
  let raw: string
  try {
    raw = JSON.stringify(input)
  } catch {
    throw new TypeError('Request must be serializable JSON')
  }
  if (!raw) throw new TypeError('Expected a JSON request object')
  const req: unknown = JSON.parse(raw)
  if (!record(req)) throw new TypeError('Expected a JSON request object')
  const generation = req.generationConfig ?? req.generation_config
  const config = record(generation) ? generation : {}
  const reserve =
    options.reserveTokens ??
    req.max_output_tokens ??
    req.max_completion_tokens ??
    req.max_tokens ??
    config.maxOutputTokens ??
    config.max_output_tokens ??
    req.maxOutputTokens ??
    0
  const reservedTokens = integer(reserve, 'reserveTokens')
  const bytes = byteLength(raw)
  const issues: GuardIssue[] = []
  const fields: GuardField[] = []
  const toolTotals = new Map<string, number>()
  const limit = integer(options.largeToolTokens ?? 2048, 'largeToolTokens', 1)
  const min = integer(options.duplicateMinBytes ?? 512, 'duplicateMinBytes', 1)
  const seenText = new Map<string, string>()
  const seenMedia = new Map<string, string>()
  const estimation = options.countTokens ? 'custom' : 'heuristic'
  const baseline = options.previous?.estimation === estimation ? options.previous : undefined
  const prior = new Map(baseline?.fields.map((f) => [f.path, f.tokens]))
  let inputTokens = 0
  for (const { path, text, media, tool, metadata } of segments(req)) {
    const size = byteLength(text)
    const encoded = media || metadata ? 0 : base64Bytes(text)
    if (encoded) issues.push({ code: 'base64-text', path, bytes: encoded })
    const tokens = media
      ? null
      : integer(
          options.countTokens ? options.countTokens(text) : estimate(text, size, encoded),
          'token count',
        )
    const field: GuardField = { path, bytes: size, tokens }
    const oldTokens = prior.get(path)
    if (baseline && tokens !== null && oldTokens !== null)
      field.deltaTokens = tokens - (oldTokens ?? 0)
    fields.push(field)
    if (!metadata && (media ? size > 0 : size >= min)) {
      const seen = media ? seenMedia : seenText
      const first = seen.get(text)
      if (first)
        issues.push({
          code: 'duplicate',
          path,
          relatedPath: first,
          bytes: size,
          ...(tokens === null ? {} : { tokens }),
        })
      else seen.set(text, path)
    }
    if (tokens === null) {
      issues.push({ code: 'unknown-cost', path })
      continue
    }
    inputTokens = integer(inputTokens + tokens, 'input token total')
    if (tool) toolTotals.set(tool, (toolTotals.get(tool) ?? 0) + tokens)
  }
  for (const [path, tokens] of toolTotals) {
    if (tokens > limit) issues.push({ code: 'large-tool', path, tokens })
  }
  const delta = baseline ? inputTokens - baseline.inputTokens : undefined
  if (baseline && delta !== undefined && delta >= 256 && delta >= baseline.inputTokens / 4) {
    const largest = fields.reduce((a, b) => ((b.deltaTokens ?? 0) > (a.deltaTokens ?? 0) ? b : a))
    issues.push({ code: 'growth', path: largest.path, tokens: delta })
  }
  const remainingTokens = contextWindow - integer(reservedTokens + inputTokens, 'total token count')
  if (remainingTokens < 0) issues.push({ code: 'over-budget', path: '$', tokens: -remainingTokens })
  const status =
    remainingTokens < 0
      ? 'over'
      : fields.some((f) => f.tokens === null)
        ? 'unknown'
        : issues.length
          ? 'warning'
          : 'ok'
  return {
    status,
    estimation,
    ...(delta === undefined ? {} : { deltaTokens: delta }),
    bytes,
    inputTokens,
    reservedTokens,
    contextWindow,
    remainingTokens,
    fields,
    issues,
  }
}
