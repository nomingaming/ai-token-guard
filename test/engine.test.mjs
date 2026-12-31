import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeRequest } from '../dist/analyze.js'

const basic = { contextWindow: 100, countTokens: (s) => s.length }
const req = (input) => ({ input })
test('output reservation uses the caller override and preserves signed headroom', () => {
  const r = analyzeRequest(
    { input: 'Hello', max_output_tokens: 80 },
    { ...basic, reserveTokens: 96 },
  )
  assert.equal(r.inputTokens, 5)
  assert.equal(r.remainingTokens, -1)
  assert.equal(r.reservedTokens, 96)
  assert.equal(r.status, 'over')
  assert.equal(r.issues.find((i) => i.code === 'over-budget').tokens, 1)
  assert.equal(analyzeRequest({ input: 'Hello', max_output_tokens: 95 }, basic).remainingTokens, 0)
})

test('text, role, schemas and instructions are counted without printing user-defined keys', () => {
  const body = {
    instructions: 'guide',
    messages: [{ role: 'user', content: 'Ө😀' }],
    tools: [{ private_name: 'tool' }],
    response_format: { type: 'json_object' },
    max_completion_tokens: 14,
  }
  const r = analyzeRequest(body, { ...basic, contextWindow: 1000 })
  assert.equal(r.reservedTokens, 14)
  assert.equal(r.bytes, Buffer.byteLength(JSON.stringify(body)))
  assert.equal(r.fields.find((f) => f.path === '$.messages[0].content')?.bytes, 6)
  assert.equal(
    r.inputTokens,
    5 + 4 + 3 + JSON.stringify(body.tools[0]).length + JSON.stringify(body.response_format).length,
  )
  assert.doesNotMatch(JSON.stringify(r), /private_name|guide|Ө/)
})

test('unpriced images and provider history prevent a confident fit', () => {
  const body = {
    previous_response_id: 'private',
    input: [
      {
        role: 'user',
        content: [{ type: 'input_image', image_url: 'data:image/png;base64,' + 'a'.repeat(4000) }],
      },
    ],
  }
  const report = analyzeRequest(body, basic)
  assert.equal(report.status, 'unknown')
  assert.equal(report.issues.filter((i) => i.code === 'unknown-cost').length, 2)
  assert.ok(report.fields.some((f) => f.tokens === null))
  assert.ok(report.inputTokens < 100)
  assert.equal(analyzeRequest({ model: 'private' }, basic).status, 'unknown')
})

test('Base64 detector ignores repetitive words but catches data URLs and nested encoded tool output', () => {
  const letters = 'r'.repeat(1024)
  const encoded = Buffer.from('Detailed public result: 4 pieces / 2 boxes. '.repeat(50)).toString(
    'base64',
  )
  const body = {
    messages: [
      { role: 'user', content: letters },
      { role: 'user', content: 'data:image/png;base64,' + letters },
      { role: 'tool', content: JSON.stringify({ data: encoded }) },
    ],
  }
  const r = analyzeRequest(body, { contextWindow: 10000 })
  assert.deepEqual(
    r.issues.filter((i) => i.code === 'base64-text').map((i) => i.path),
    ['$.messages[1].content', '$.messages[2].content'],
  )
})

test('a custom counter may see text but never receives supported binary attachments', () => {
  const privateFile = 'data:application/pdf;base64,' + 'z'.repeat(1024)
  const data = {
    messages: [{ role: 'user', content: [{ type: 'file', file: { file_data: privateFile } }] }],
  }
  const report = analyzeRequest(data, {
    ...basic,
    countTokens: (s) => {
      assert.ok(!s.includes(privateFile))
      return 1
    },
  })
  assert.equal(report.status, 'unknown')
  assert.equal(report.fields.at(-1).tokens, null)
})

test('a new tool response is attributed to the current turn, without mutating the baseline', () => {
  const options = { ...basic, contextWindow: 8192 }
  const base = analyzeRequest({ messages: [{ role: 'user', content: 'Go' }] }, options)
  const prior = JSON.stringify(base)
  const r = analyzeRequest(
    {
      messages: [
        { role: 'user', content: 'Go' },
        { role: 'tool', content: 'x'.repeat(400) },
      ],
    },
    { ...options, previous: base },
  )
  assert.equal(r.deltaTokens, 404)
  assert.equal(r.fields.at(-1).deltaTokens, 400)
  assert.equal(r.fields[1].deltaTokens, 0)
  assert.equal(r.issues.find((i) => i.code === 'growth')?.path, '$.messages[1].content')
  assert.equal(JSON.stringify(base), prior)
  const reset = analyzeRequest(req('small'), { ...options, previous: r })
  assert.equal(reset.deltaTokens, 5 - r.inputTokens)
  assert.ok(!reset.issues.some((i) => i.code === 'growth'))
})
test('different counting modes are never compared', () => {
  const earlier = analyzeRequest(req('a'), basic)
  const later = analyzeRequest(req('multiple'), { contextWindow: 100, previous: earlier })
  assert.equal(later.deltaTokens, undefined)
})

test('structured output and snake_case Gemini reserves affect estimates', () => {
  const schema = {
    type: 'object',
    properties: { salary: { type: 'string', description: 'x'.repeat(300) } },
  }
  const snake = analyzeRequest(
    { contents: [{ parts: [{ text: 'Hi' }] }], generation_config: { max_output_tokens: 100 } },
    basic,
  )
  assert.equal(snake.reservedTokens, 100)
  assert.equal(snake.status, 'over')
  for (const payload of [
    { generationConfig: { responseJsonSchema: schema } },
    { generation_config: { response_schema: schema } },
    { output_config: { format: { type: 'json_schema', schema } } },
    { output_format: schema },
  ]) {
    const r = analyzeRequest({ ...payload, input: 'hello' }, basic)
    assert.equal(r.status, 'over')
    assert.ok(!JSON.stringify(r).includes('salary'))
  }
})

test('wrapped MIME data is found without treating prose as a single Base64 string', () => {
  const encoded = Buffer.from('monthly supplier record. '.repeat(150)).toString('base64')
  const wrapped = encoded.match(/.{1,76}/g).join('\r\n')
  const r = analyzeRequest(req('Please review:\n' + wrapped + '\nEnd.'), { contextWindow: 99999 })
  assert.ok(r.issues.some((i) => i.code === 'base64-text'))
  const prose = analyzeRequest(req('Shelf14 notes AB99 reported input\n'.repeat(110)), {
    contextWindow: 99999,
  })
  assert.deepEqual(prose.issues, [])
})

test('the tokens of an exact duplicate are reported as a potential saving', () => {
  const r = analyzeRequest(
    { input: ['s'.repeat(560), 's'.repeat(560)] },
    { ...basic, contextWindow: 2000 },
  )
  assert.equal(r.issues.find((i) => i.code === 'duplicate').tokens, 560)
  assert.equal(r.inputTokens, 1120)
})

test('option validation and cyclic input errors never print content', () => {
  for (const invalid of [-4, 0, 2.5, NaN, Infinity, Number.MAX_VALUE])
    assert.throws(() => analyzeRequest({ input: 'x' }, { contextWindow: invalid }), RangeError)
  assert.throws(
    () => analyzeRequest(req('private'), { ...basic, countTokens: () => -1 }),
    RangeError,
  )
  const circular = { input: 'private' }
  circular.private = circular
  assert.throws(
    () => analyzeRequest(circular, basic),
    (e) => e instanceof TypeError && !e.message.includes('private'),
  )
})

test('repeated provider file IDs are flagged even if the reference is short', () => {
  const ref = { type: 'input_file', file_id: 'private-file-123' }
  const r = analyzeRequest({ input: [{ role: 'user', content: [ref, ref] }] }, basic)
  assert.deepEqual(
    r.issues.find((i) => i.code === 'duplicate')?.relatedPath,
    '$.input[0].content[0]',
  )
  assert.doesNotMatch(JSON.stringify(r), /private-file-123/)
  assert.equal(r.status, 'unknown')
  assert.equal(r.issues.find((i) => i.code === 'duplicate').tokens, undefined)
})

test('a wrapped binary upload is recognized before the threshold even with file names', () => {
  const source = { type: 'base64', media_type: 'application/pdf', data: 'a'.repeat(800) }
  const doc = { type: 'document', source }
  const r = analyzeRequest({ messages: [{ role: 'user', content: [doc, doc] }] }, basic)
  assert.deepEqual(
    r.issues.map((i) => i.code),
    ['unknown-cost', 'duplicate', 'unknown-cost'],
  )
})

test('messages with unfamiliar content are not marked as fitting based only on the role', () => {
  const r = analyzeRequest({ messages: [{ role: 'user', payload: 'unrecognized' }] }, basic)
  assert.equal(r.status, 'unknown')
  assert.ok(!JSON.stringify(r).includes('unrecognized'))
})

test('long opaque nested keys and tool content do not appear in diagnostics', () => {
  const body = {
    input: [
      {
        type: 'function_call_output',
        output: JSON.stringify({ privateName: 'privateContent'.repeat(100) }),
      },
    ],
  }
  const copy = structuredClone(body)
  const r = analyzeRequest(body, { contextWindow: 50, largeToolTokens: 12 })
  assert.doesNotMatch(JSON.stringify(r), /privateName|privateContent/)
  assert.deepEqual(body, copy)
})
