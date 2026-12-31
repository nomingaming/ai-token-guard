import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeRequest } from '../dist/analyze.js'

// Synthetic fixtures only. The marker lets us check that reports hide the original data.
const marker = 'synthetic-private-draft-g7p4'
const lines = (n, format) => Array.from({ length: n }, (_, i) => format(i + 1)).join('\n')
const handbook = lines(
  14,
  (i) => `Section ${i} — Check sample ${i} for defects before packing. Reference ${marker}.`,
)
const notes = lines(
  12,
  (i) => `Хэсэг ${i}. Агуулахын ${i}-р тавиурын барааг тоолж, бүртгэлийн дүнтэй тулгав.`,
)
const message = (role, content) => ({ role, content })
const chat = (...messages) => ({ messages })
const user = (content) => message('user', content)
const text = (value) => ({ type: 'text', text: value })
const part = (value) => ({ text: value })
const gemini = (...parts) => ({ contents: [{ role: 'user', parts }] })
const responses = (...content) => ({ input: [user(content)] })
const inputText = (value) => ({ type: 'input_text', text: value })
const encode = (value) => Buffer.from(value, 'utf8').toString('base64')
const products = lines(
  60,
  (i) => `sku-${i},shelf-${i % 10},${i * 37},${i % 2 ? 'packed' : 'waiting'}`,
)
const stock = encode('sku,shelf,count,state\n' + products)
const attachment = (filename) => ({
  type: 'input_file',
  filename,
  file_data: 'data:text/csv;base64,' + stock,
})
const inlineStock = () => ({ inlineData: { mimeType: 'text/csv', data: stock } })
const rows = Array.from({ length: 120 }, (_, id) => ({
  id,
  label: `Package ${id}`,
  zone: `West ${1 + (id % 7)}`,
  count: id * 31,
}))
const protectedValues = [
  marker,
  notes.slice(0, 36),
  'sku-1,shelf-1,37,packed',
  'Package 10',
  ...[stock, encode(handbook), encode(notes), encode(JSON.stringify(rows))].map((s) =>
    s.slice(0, 44),
  ),
]
const task = 'Which storage zone has the most stock?'
const callId = 'call_stock'
const toolName = 'read_stock'
const toolChat = (content) =>
  chat(
    user(task),
    {
      role: 'assistant',
      tool_calls: [{ id: callId, type: 'function', function: { name: toolName, arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: callId, content },
  )
const anthropicTool = (content) =>
  chat(
    user(task),
    message('assistant', [{ type: 'tool_use', id: callId, name: toolName, input: {} }]),
    user([{ type: 'tool_result', tool_use_id: callId, content }]),
  )
const responsesTool = (output) => ({
  input: [
    user(task),
    { type: 'function_call', name: toolName, call_id: callId, arguments: '{}' },
    { type: 'function_call_output', call_id: callId, output },
  ],
})
const geminiTool = (items) => ({
  contents: [
    { role: 'user', parts: [part(task)] },
    { role: 'model', parts: [{ functionCall: { name: toolName, args: {} } }] },
    { role: 'user', parts: [{ functionResponse: { name: toolName, response: { items } } }] },
  ],
})

function scenario(name, request, expected, options = {}) {
  test(`corpus / ${expected} / ${name}`, () => {
    const report = analyzeRequest(request, {
      contextWindow: 128_000,
      largeToolTokens: 200,
      duplicateMinBytes: 512,
      ...options,
    })
    const codes = report.issues.map((issue) => issue.code)
    const serialized = JSON.stringify(report)
    for (const value of protectedValues) {
      assert.ok(!serialized.includes(value), 'report exposed private text or file content')
    }
    if (expected === 'clean') {
      assert.deepEqual(codes, [])
      assert.equal(report.status, 'ok')
    } else if (expected === 'media') {
      assert.ok(
        codes.every((code) => code === 'unknown-cost'),
        `unexpected codes: ${codes}`,
      )
    } else {
      assert.ok(codes.includes(expected), `expected ${expected}, got ${JSON.stringify(codes)}`)
      if (expected === 'over-budget') {
        assert.equal(report.status, 'over')
        if (options.reserveTokens) {
          assert.ok(
            report.inputTokens <= options.contextWindow,
            'input should fit without the reserve',
          )
          assert.ok(report.inputTokens + options.reserveTokens > options.contextWindow)
        }
      }
    }
  })
}

scenario(
  'resumed chat reattaches the packing rules',
  chat(message('system', handbook), user('Check sample 5.'), message('system', handbook)),
  'duplicate',
)
scenario(
  'retrieval inserts the same source twice in Anthropic blocks',
  chat(user([text(products), text('Count packed units.'), text(products)])),
  'duplicate',
)
scenario(
  'Responses receives identical files with different names',
  responses(attachment('stock.csv'), attachment('stock-copy.csv')),
  'duplicate',
)
scenario(
  'Gemini request uploads the same inline attachment twice',
  gemini(inlineStock(), part('Compare the reports.'), inlineStock()),
  'duplicate',
)
scenario(
  'Cyrillic field notes repeated in Responses input',
  responses(inputText(notes), inputText('Энэ тайланг нэгтгэ.'), inputText(notes)),
  'duplicate',
)

scenario(
  'CSV pasted in a chat message instead of uploaded',
  chat(user('Please reconcile this export.\n' + stock)),
  'base64-text',
)
scenario(
  'an encoded document in an Anthropic text block',
  chat(user([text('Summarize the rules.'), text(encode(handbook))])),
  'base64-text',
)
scenario(
  'data URI copied into a Responses text field',
  responses(inputText('Can you read data:text/csv;base64,' + stock + ' ?')),
  'base64-text',
)
scenario(
  'encoded tool export pasted into a Gemini prompt',
  gemini(part('What are the missing records?'), part(encode(JSON.stringify(rows)))),
  'base64-text',
)
scenario(
  'Cyrillic memo copied from an email in encoded form',
  chat(user('Товч дүгнэлт гарга.\n' + encode(notes) + '\nБаярлалаа.')),
  'base64-text',
)

scenario('chat tool returns every warehouse row', toolChat(JSON.stringify(rows)), 'large-tool')
scenario(
  'Anthropic tool emits the entire handbook',
  anthropicTool(handbook + '\n' + products),
  'large-tool',
)
scenario(
  'Responses function dumps all records',
  responsesTool(JSON.stringify({ data: rows })),
  'large-tool',
)
scenario('Gemini function returns a large structured object', geminiTool(rows), 'large-tool')
scenario(
  'Anthropic tool emits nested text blocks',
  anthropicTool([text('Latest counts'), text(JSON.stringify(rows))]),
  'large-tool',
)

const small = { contextWindow: 256 }
const reserved = { contextWindow: 256, reserveTokens: 240 }
scenario(
  'chat import alone exceeds a small context window',
  chat(user(JSON.stringify(rows))),
  'over-budget',
  small,
)
scenario(
  'long Mongolian report exceeds Gemini input budget',
  gemini(part(notes + '\n' + handbook)),
  'over-budget',
  small,
)
scenario(
  'Responses full export leaves no input space',
  responses(inputText(products + '\n' + handbook)),
  'over-budget',
  small,
)
scenario(
  'reserved answer space pushes a small Anthropic prompt over the limit',
  chat(
    user([
      text(
        'List all missing fields in the latest count sheet, grouped by warehouse. ' +
          'Give the area, shelf, date and name of the field for each incomplete item.',
      ),
    ]),
  ),
  'over-budget',
  reserved,
)
scenario(
  'reserved answer space prevents a chat summary',
  chat(
    user(
      'Write a one paragraph summary of outstanding issues in the stock report. ' +
        'Give a short recommendation for the receiving team and one for the warehouse manager.',
    ),
  ),
  'over-budget',
  reserved,
)

// Twenty controls. Typed media can legitimately have an unknown cost.
scenario('short English chat', chat(user(task)), 'clean')
scenario(
  'Mongolian question and answer',
  chat(user('Өнөөдөр хэдэн хайрцаг ирсэн бэ?'), message('assistant', 'Нийт 25 хайрцаг ирлээ.')),
  'clean',
)
scenario(
  'Japanese and English parts',
  gemini(part('在庫を確認してください。'), part('Reply in English.')),
  'clean',
)
scenario('one copy of a long internal document', chat(user(handbook)), 'clean')
scenario(
  'similar documents with one changed field',
  responses(inputText(notes), inputText(notes.replace('Хэсэг 9.', 'Хэсэг 9а.'))),
  'clean',
)
scenario(
  'short acknowledgements repeat normally',
  chat(user('Go ahead.'), message('assistant', 'Continue with the next bin?'), user('Go ahead.')),
  'clean',
)
scenario(
  'same short label appears in multiple text blocks',
  chat(user([text('Quantity'), text('Count'), text('Quantity')])),
  'clean',
)
scenario(
  'text includes a short encoded sample',
  gemini(part('What is the decoded value of ' + encode('sample stock') + '?')),
  'clean',
)
scenario(
  'ordinary source code',
  chat(
    user('Review this helper.\n```js\nconst sum = xs => xs.reduce((a, x) => a + x.count, 0)\n```'),
  ),
  'clean',
)
scenario(
  'JSON in user content is outside the tool-result cap',
  responses(inputText(JSON.stringify(rows))),
  'clean',
)
scenario('small chat tool result', toolChat('{"zone":"West 4","count":93}'), 'clean')
scenario('small Anthropic tool result', anthropicTool([text('West 5 has 61 units.')]), 'clean')
scenario('small Responses function result', responsesTool('{"items":[]}'), 'clean')
scenario('small structured Gemini result', geminiTool(rows.slice(0, 2)), 'clean')
scenario('short response with generous output reserve', chat(user('Confirm receipt.')), 'clean', {
  contextWindow: 4096,
  reserveTokens: 1024,
})
scenario('input as a simple string', { input: 'Translate shelf into Mongolian.' }, 'clean')
scenario(
  'tool definition with required parameters',
  {
    messages: [user('Check shelf 4.')],
    tools: [
      {
        type: 'function',
        function: {
          name: toolName,
          description: 'Read inventory counts by shelf.',
          parameters: {
            type: 'object',
            properties: { shelf: { type: 'integer' } },
            required: ['shelf'],
          },
        },
      },
    ],
  },
  'clean',
)
scenario(
  'single correctly typed Responses attachment',
  responses(inputText('List stock by zone.'), attachment('daily.csv')),
  'media',
)
scenario('single correctly typed Gemini attachment', gemini(part(task), inlineStock()), 'media')
// The guard inspects the request envelope only. The PDF body is a synthetic stand-in.
scenario(
  'Anthropic PDF document with base64 source',
  chat(
    user([
      {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: encode('%PDF-1.7\n' + handbook + '\n%%EOF'),
        },
      },
      text('Read this PDF.'),
    ]),
  ),
  'media',
)
