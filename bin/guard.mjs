#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { analyzeRequest } from '../dist/analyze.js'

const usage = 'ai-token-guard --context N [--reserve N] < request.json'
async function main() {
  const { values } = parseArgs({
    options: {
      context: { type: 'string' },
      reserve: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  if (
    !values.context ||
    !/^\d+$/.test(values.context) ||
    (values.reserve !== undefined && !/^\d+$/.test(values.reserve))
  )
    throw new Error()
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 8 * 1024 * 1024) throw new Error()
    chunks.push(chunk)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  const report = analyzeRequest(JSON.parse(text), {
    contextWindow: Number(values.context),
    reserveTokens: values.reserve === undefined ? undefined : Number(values.reserve),
  })
  console.log(JSON.stringify(report, null, 2))
  if (report.status === 'over') process.exitCode = 1
}
main().catch(() => {
  console.error('Expected valid budgets and one UTF-8 JSON object up to 8 MiB.\n' + usage)
  process.exitCode = 2
})
