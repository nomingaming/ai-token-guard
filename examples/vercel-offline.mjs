// Optional consumer example. Run with ai 7 and @ai-sdk/anthropic 4 installed.
// Uses the provider's actual JSON serialization, a dummy key and a fake transport.
import { generateText } from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { analyzeRequest, guardFetch } from 'ai-token-guard'
import assert from 'node:assert/strict'

const request = { messages: [{ role: 'user', content: 'Summarize the warehouse notes.' }] }
const contextWindow = 4096
const previous = analyzeRequest(request, { contextWindow })
const reports = []
let sent = 0
const provider = createAnthropic({
  apiKey: 'local-test-placeholder',
  fetch: guardFetch({
    contextWindow,
    previous,
    blockOnOver: true,
    onReport: (report) => reports.push(report),
    fetch: async () => {
      sent++
      return Response.json({
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'Mock response' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 2 },
      })
    },
  }),
})
const run = (system) =>
  generateText({
    model: provider('claude-sonnet-4-5'),
    ...request,
    system,
    maxOutputTokens: 128,
    maxRetries: 0,
  })
const large = 'The following is a synthetic attachment. '.repeat(500)
assert.equal((await run('Read the report.')).text, 'Mock response')
await assert.rejects(run(large))
assert.equal(sent, 1)
assert.equal(reports.length, 2)
assert.equal(reports[0].reservedTokens, 128)
assert.equal(reports[1].status, 'over')
assert.match(reports[1].issues.find((issue) => issue.code === 'growth').path, /system/)
assert.ok(!JSON.stringify(reports).includes('synthetic attachment'))
console.table(
  reports.map(({ status, inputTokens, reservedTokens, deltaTokens }) => ({
    status,
    inputTokens,
    reservedTokens,
    deltaTokens,
  })),
)
console.log('Passed. Only the smaller request reached the fake transport.')
