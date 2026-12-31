// Keep arbitrary payload keys inside JSON segments. Only schema-known keys
// and numeric indices are allowed into report paths.
type RecordValue = Record<string, unknown>
export const record = (v: unknown): v is RecordValue =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

interface Segment {
  path: string
  text: string
  media?: boolean
  tool?: string
  metadata?: boolean
}

function attachment(value: RecordValue): string | undefined {
  for (const key of [
    'inlineData',
    'inline_data',
    'fileData',
    'file_data',
    'file_url',
    'source',
    'file',
    'image_url',
    'input_audio',
  ]) {
    const part = value[key]
    if (typeof part === 'string') return part
    if (record(part)) {
      for (const name of ['data', 'url', 'fileUri', 'file_data', 'file_id', 'fileId']) {
        if (typeof part[name] === 'string') return part[name]
      }
    }
  }
  if (typeof value.data === 'string') return value.data
  if (typeof value.file_id === 'string') return value.file_id
  return undefined
}

const mediaTypes = new Set([
  'input_file',
  'input_image',
  'image_url',
  'image',
  'file',
  'input_audio',
  'document',
  'audio',
  'video',
  'file-data',
  'image-data',
  'file-url',
  'image-url',
])

export function segments(req: RecordValue): Segment[] {
  const result: Segment[] = []
  const unknown = (path: string, text = '') => result.push({ path, text, media: true })
  function walk(value: unknown, path: string, tool?: string, depth = 0): void {
    if (depth > 32) {
      unknown(path)
      return
    }
    if (typeof value === 'string') {
      result.push({ path, text: value, tool })
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, path + '[' + i + ']', tool, depth + 1))
      return
    }
    if (!record(value)) {
      if (value != null) unknown(path)
      return
    }
    const type = value.type
    if (
      (typeof type === 'string' && mediaTypes.has(type)) ||
      value.inlineData ||
      value.inline_data ||
      value.fileData ||
      value.file_data
    ) {
      unknown(path, attachment(value))
      return
    }
    if (record(value.functionResponse) || record(value.function_response)) {
      const key = value.functionResponse ? 'functionResponse' : 'function_response'
      const at = path + '.' + key
      result.push({ path: at, text: JSON.stringify(value[key]), tool: at })
      return
    }
    if (
      type === 'function_call' ||
      type === 'tool_use' ||
      value.functionCall ||
      value.function_call
    ) {
      result.push({ path, text: JSON.stringify(value) })
      return
    }
    if (typeof value.role === 'string')
      result.push({ path: path + '.role', text: value.role, metadata: true })
    const before = result.length
    for (const key of ['content', 'parts', 'text', 'output']) {
      if (value[key] == null) continue
      const at = path + '.' + key
      const isResult =
        value.role === 'tool' ||
        type === 'tool_result' ||
        type === 'function_call_output' ||
        type === 'tool-result'
      walk(value[key], at, isResult ? at : tool, depth + 1)
    }
    if (value.tool_calls)
      result.push({ path: path + '.tool_calls', text: JSON.stringify(value.tool_calls) })
    if (before === result.length) {
      if (tool) result.push({ path, text: JSON.stringify(value), tool })
      else unknown(path)
    }
  }

  for (const key of [
    'instructions',
    'system',
    'systemInstruction',
    'system_instruction',
    'prompt',
    'input',
    'messages',
    'contents',
  ]) {
    if (req[key] != null) walk(req[key], '$.' + key)
  }
  for (const key of ['tools', 'functions', 'response_format', 'tool_choice', 'output_format']) {
    const value = req[key]
    if (Array.isArray(value)) {
      value.forEach((item, i) =>
        result.push({ path: '$.' + key + '[' + i + ']', text: JSON.stringify(item) }),
      )
    } else if (value != null) result.push({ path: '$.' + key, text: JSON.stringify(value) })
  }
  if (record(req.text) && req.text.format)
    result.push({ path: '$.text.format', text: JSON.stringify(req.text.format) })
  if (record(req.output_config) && req.output_config.format)
    result.push({ path: '$.output_config.format', text: JSON.stringify(req.output_config.format) })
  for (const name of ['generationConfig', 'generation_config']) {
    const config = req[name]
    if (!record(config)) continue
    for (const key of [
      'responseSchema',
      'response_schema',
      'responseJsonSchema',
      'response_json_schema',
    ]) {
      if (config[key] != null)
        result.push({ path: '$.' + name + '.' + key, text: JSON.stringify(config[key]) })
    }
  }
  for (const key of ['previous_response_id', 'conversation', 'cachedContent', 'cached_content']) {
    if (req[key] != null) unknown('$.' + key)
  }
  if (result.length === 0) unknown('$')
  return result
}
