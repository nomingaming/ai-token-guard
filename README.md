# AI Token Guard

Inspect an AI request **before sending it**. A local report points to duplicate content, files accidentally pasted as text, large tool results and context overflow. Compare two stages to see where the request grew. Node.js 20+, ESM, TypeScript declarations and zero runtime dependencies.

[Монгол заавар](https://github.com/nomingaming/ai-token-guard/blob/main/README.mn.md) · [Download the offline playground](https://github.com/nomingaming/ai-token-guard/releases/latest/download/playground.html) · [MIT license](https://github.com/nomingaming/ai-token-guard/blob/main/LICENSE)

## Install

```sh
npm install ai-token-guard
```

## Inspect a request

```js
import { analyzeRequest } from 'ai-token-guard'

const options = { contextWindow: 4096, reserveTokens: 1024 }
const message = { role: 'user', content: 'Review this document. '.repeat(50) }
const before = analyzeRequest({ messages: [message] }, options)
const after = analyzeRequest({ messages: [message, message] }, {
  ...options, previous: before
})

console.log(after.status, after.remainingTokens, after.deltaTokens)
console.table(after.issues)
```

The second copy is still counted. The duplicate finding identifies both paths, with a potential token saving for text. Your application decides whether a repetition is intentional. The analyzer never rewrites the request.

## Inspect serialized JSON at dispatch

Pass a wrapped fetch to one provider client. The callback receives paths and measurements before dispatch. Here the transport returns a mock response, so the example works offline.

```js
import { guardFetch } from 'ai-token-guard'

const send = guardFetch({
  contextWindow: 4096,
  blockOnOver: true,
  onReport(report) {
    console.table(report.issues)
  },
  fetch: async () => new Response('Offline test')
})

await send('https://example.invalid/messages', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ input: 'Hello', max_output_tokens: 128 })
})
```

Omit the mock transport to forward requests via the platform fetch. A real API request will then go to its original destination. For a Vercel AI SDK adapter, pass the wrapped function to the provider’s [custom fetch option](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic). Use a fresh wrapper per baseline when comparing concurrent conversations. The library keeps no global history.

- `onReport` is required and awaited. A thrown error or rejected promise prevents dispatch.
- `blockOnOver` defaults to false. When enabled, a negative estimated remainder rejects the request before dispatch. Warnings and unpriced media alone never cause rejection.
- Only JSON object POSTs with an application/json or application/*+json media type are inspected. String bodies, UTF-8 byte buffers, array views and readable Request clones are supported. Inspection is capped at 2 MiB by default. Set `maxInspectBytes` to a positive safe integer to change it.
- **Unsupported, malformed and oversized bodies pass through without a report, even when blocking is enabled.** Do a separate application-level validation if your workflow requires every request to be inspected. Invalid budget options or a failing custom counter throw.
- The analyzer does no I/O. The transport wrapper calls the selected fetch. Built-in reports exclude request text, arbitrary schema keys, file data, URLs and headers. A custom tokenizer receives the text segments in memory. Only use callbacks you trust.

## Behavior

| Setting | Meaning |
| --- | --- |
| `contextWindow` | Required positive integer for the chosen model. |
| `reserveTokens` | Nonnegative override for the completion budget. Otherwise use a recognized output limit from the request, falling back to zero. Reserving zero explicitly overrides a request limit. |
| `previous` | A previous report. Total input delta and field deltas use the same counting mode. Use the same custom counter for both. Fields are matched by path, so inserting a message can shift subsequent matches. |
| `countTokens` | Optional synchronous function from a string to a nonnegative safe integer. Invoked per priced segment. |
| `duplicateMinBytes` | Minimum repeated text size in UTF-8 bytes, default 512. Nonempty attachment data or references are matched separately at any length. |
| `largeToolTokens` | Per-result warning threshold in tokens, default 2048. |

Recognizes common Chat Completions, Responses, Anthropic Messages and Gemini JSON structures. The parser checks role strings, visible content, instructions, tools, selected schemas, and common output limits. File and media blocks, server-side history and unknown parts can have unpriced cost. Fields outside these shapes can go uncounted. Use plain, serializable request objects.

| Issue | Trigger |
| --- | --- |
| `duplicate` | A segment exactly matches a previous segment in the same request. |
| `base64-text` | At least 512 likely standard Base64 characters in text. This uses a heuristic. Some encoded strings will be missed and some opaque IDs can match. |
| `large-tool` | One tool result exceeds its configured threshold. |
| `over-budget` | Input plus reserved tokens exceeds the context window. The finding reports the excess. |
| `unknown-cost` | A recognized part has no usable local count. The reported remainder excludes it. |
| `growth` | Known input grew by at least 256 tokens and at least 25% versus the supplied baseline. The path marks the largest measured field increase. |

Status precedence is `over`, `unknown`, `warning`, `ok`. Request bytes refer to compact UTF-8 JSON. Field bytes measure selected segments. Their sum excludes the JSON envelope. The lightweight estimate uses UTF-8 size with extra weight for non-ASCII text and likely Base64. It can differ substantially from model usage. A custom tokenizer can improve text counts, but provider framing, caching, hidden context and media can still affect billed usage.

## Command line

```sh
printf '%s' '{"input":"Hello"}' | npx --no-install ai-token-guard --context 4096 --reserve 512
```

One UTF-8 JSON object on standard input, up to 8 MiB. Output is a JSON report. Exit 0 for a completed analysis without measured overflow, 1 for overflow, 2 for invalid input or arguments. Check the report for unknown costs and warnings.

## Work from source

```sh
npm ci
npm test
npm run demo
npm run playground
npm pack
```

Open `playground.html` directly in a browser. It contains the local analyzer, editable JSON, four synthetic examples and a snapshot comparison. No server, storage or API key is needed.

The test suite includes 40 synthetic cases, engine checks, local transport tests and CLI tests. For optional integration checks, install these dependencies in a scratch project with `ai-token-guard` installed. Copy [vercel-offline.mjs](https://github.com/nomingaming/ai-token-guard/blob/main/examples/vercel-offline.mjs) and [with-tokenizer.mjs](https://github.com/nomingaming/ai-token-guard/blob/main/examples/with-tokenizer.mjs) into that project.

```sh
npm install ai@7.1.23 @ai-sdk/anthropic@4.0.129 zod@4.6.7 gpt-tokenizer@4.1.2
node vercel-offline.mjs
node with-tokenizer.mjs
```

The Vercel example uses the provider's serializer with an injected fake transport. The tokenizer example uses the o200k_base encoding for text. No live credentials or model calls are involved.

## License

[MIT](https://github.com/nomingaming/ai-token-guard/blob/main/LICENSE) © 2027 nomingaming.
