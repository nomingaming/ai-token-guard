import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { analyzeRequest } from '../dist/analyze.js'
import { guardFetch } from '../dist/fetch.js'

const url = 'https://example.invalid/chat?key=secret-query'
const payload = { messages: [{ role: 'user', content: 'secret-message Ө🌍' }] }
const post = {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'secret-header' },
  body: JSON.stringify(payload),
}
const budget = { contextWindow: 1024 }

test('reports on JSON before forwarding the original arguments and response', async () => {
  const init = runInNewContext('JSON.parse(data)', { data: JSON.stringify(post) })
  const response = new Response('ok')
  const reports = []
  const send = guardFetch({
    ...budget,
    onReport: (report) => reports.push(report),
    fetch: async (input, options) => {
      assert.deepEqual(reports, [analyzeRequest(payload, budget)])
      assert.doesNotMatch(JSON.stringify(reports), /secret-/)
      assert.equal(input, url)
      assert.equal(options, init)
      return response
    },
  })
  assert.equal(await send(url, init), response)
})

test('over-budget JSON is blocked only on request, with a redacted error', async () => {
  const input = { input: 'secret-prompt' }
  const init = { ...post, body: JSON.stringify(input) }
  const required = analyzeRequest(input, budget).inputTokens
  let sent = 0
  const reports = []
  const settings = {
    contextWindow: 1,
    onReport: (report) => reports.push(report),
    fetch: async () => {
      sent++
      return new Response()
    },
  }
  await guardFetch(settings)(url, init)
  await assert.rejects(guardFetch({ ...settings, blockOnOver: true })(url, init), (error) => {
    assert.match(error.message, /budget/i)
    assert.doesNotMatch(error.stack + JSON.stringify(error), /secret-/)
    return true
  })
  assert.equal(sent, 1)
  assert.equal(reports.length, 2)
  assert.ok(reports.every((report) => report.remainingTokens < 0))
  await guardFetch({ ...settings, contextWindow: required, blockOnOver: true })(url, init)
  assert.equal(reports.at(-1).remainingTokens, 0)
  assert.equal(sent, 2)
})

test('passes through uninspectable bodies, non-JSON media types and non-POST requests', async () => {
  const inputs = [
    { ...post, method: 'PUT' },
    { ...post, headers: {} },
    { ...post, headers: { ...post.headers, Authorization: 'secret-header\ninvalid' } },
    { ...post, headers: { 'Content-Type': 'text/plain' } },
    { ...post, headers: { 'Content-Type': 'application/jsonp' } },
    { ...post, body: '{secret-malformed' },
    { ...post, body: 'null' },
    { ...post, body: '[]' },
    { ...post, body: new Uint8Array([0xff, 0xfe]) },
    { ...post, body: new Blob([post.body]) },
  ]
  const seen = []
  const send = guardFetch({
    ...budget,
    onReport: () => assert.fail('Unexpected inspection'),
    fetch: async (_, init) => {
      seen.push(init)
      return new Response()
    },
  })
  for (const init of inputs) await send(url, init)
  assert.deepEqual(seen, inputs)
})

test('the inspection limit counts UTF-8 bytes, inclusive, for JSON and +json', async () => {
  const size = Buffer.byteLength(post.body)
  const reports = []
  const settings = {
    ...budget,
    onReport: (report) => reports.push(report),
    fetch: async () => new Response(),
  }
  await guardFetch({ ...settings, maxInspectBytes: size - 1 })(url, post)
  assert.equal(reports.length, 0)
  const send = guardFetch({ ...settings, maxInspectBytes: size })
  await send(url, { ...post, headers: [['content-type', 'Application/Vnd.Ai+JSON']] })
  assert.equal(reports.length, 1)
  assert.throws(() => guardFetch({ ...settings, maxInspectBytes: NaN }), RangeError)
})

test('checks a Request clone and leaves the original body available to fetch', async () => {
  const request = new Request(url, post)
  const reports = []
  const send = guardFetch({
    ...budget,
    onReport: (report) => reports.push(report),
    fetch: async (...args) => {
      assert.equal(args.length, 1)
      const [input] = args
      assert.equal(input, request)
      assert.equal(await input.text(), post.body)
      return new Response()
    },
  })
  await send(request)
  assert.deepEqual(reports, [analyzeRequest(payload, budget)])
})

test('stops reading an oversized Request even without a content-length header', async () => {
  let pulls = 0
  const request = new Request(url, {
    ...post,
    duplex: 'half',
    body: new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('12345678'))
        if (++pulls === 20) controller.close()
      },
    }),
  })
  const send = guardFetch({
    ...budget,
    maxInspectBytes: 8,
    onReport: () => assert.fail('Unexpected inspection'),
    fetch: async (input) => {
      assert.ok(pulls < 20)
      assert.equal(await input.text(), '12345678'.repeat(20))
      return new Response()
    },
  })
  await send(request)
})

test('a rejected report hook propagates to the caller without dispatch', async () => {
  const failure = new Error('report unavailable')
  let dispatched = false
  const send = guardFetch({
    ...budget,
    onReport: async () => {
      throw failure
    },
    fetch: async () => {
      dispatched = true
      return new Response()
    },
  })
  await assert.rejects(send(url, post), (error) => error === failure)
  assert.equal(dispatched, false)
})

test('aborting a pending inspection releases the clone before the upload completes', async () => {
  const controller = new AbortController()
  let upload
  const request = new Request(url, {
    ...post,
    duplex: 'half',
    signal: controller.signal,
    body: new ReadableStream({
      start(stream) {
        upload = stream
      },
    }),
  })
  const send = guardFetch({
    ...budget,
    onReport: () => assert.fail('Unexpected inspection'),
    fetch: async (input) => {
      input.signal.throwIfAborted()
      return new Response()
    },
  })
  const result = assert.rejects(send(request), { name: 'AbortError' })
  controller.abort()
  await new Promise((resolve) => setImmediate(resolve))
  upload.enqueue(new TextEncoder().encode(post.body))
  upload.close()
  await result
})

test('bounded JSON bytes, including a subarray view, follow the same pre-send policy', async () => {
  const wrapped = Buffer.from('__' + post.body + '__')
  const view = wrapped.subarray(2, -2)
  const bytes = new TextEncoder().encode(post.body)
  const reports = []
  const send = guardFetch({
    contextWindow: 1,
    blockOnOver: true,
    onReport: (r) => reports.push(r),
    fetch: async () => assert.fail('must not dispatch over-budget bytes'),
  })
  for (const body of [view, bytes, bytes.buffer, new DataView(bytes.buffer)])
    await assert.rejects(send(url, { ...post, body }), /budget/)
  assert.equal(reports.length, 4)
})
