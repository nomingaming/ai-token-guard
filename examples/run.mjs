import { analyzeRequest, guardFetch } from 'ai-token-guard'

const options = { contextWindow: 2048, reserveTokens: 512 }
const input = { messages: [{ role: 'user', content: 'Which deliveries were delayed?' }] }
const previous = analyzeRequest(input, options)
const result = JSON.stringify(
  Array.from({ length: 240 }, (_, i) => ({ id: i, state: 'in transit' })),
)
const expanded = {
  messages: [
    ...input.messages,
    { role: 'tool', content: result },
    { role: 'tool', content: result },
  ],
}

const send = guardFetch({
  ...options,
  previous,
  blockOnOver: true,
  onReport: (report) => console.log(JSON.stringify(report, null, 2)),
  fetch: async () => new Response('Offline example'),
})
try {
  await send('https://example.invalid/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(expanded),
  })
} catch (error) {
  if (!/exceeds the request budget/.test(error.message)) throw error
  console.log('The example stopped before dispatch. No network was used.')
}
