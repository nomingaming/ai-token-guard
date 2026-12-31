// Scan each run once. An explicit data URL is stronger evidence than a long word.
// No decoding is required, and no file or URL is ever opened.
export function base64Bytes(text: string): number {
  if (text.length < 512) return 0
  // Join consecutive long MIME lines only. Removing all whitespace would
  // make long paragraphs look like an encoded attachment.
  if (text.includes('\n')) {
    text = text.replace(/^[A-Za-z0-9+/]{40,128}\r?\n(?=[A-Za-z0-9+/]{4,128}={0,2}\r?$)/gm, (line) =>
      line.trimEnd(),
    )
  }
  let total = 0
  for (const match of text.matchAll(/[A-Za-z0-9+/]+={0,2}/g)) {
    const run = match[0]
    if (run.length < 512) continue
    const prefix = text.slice(Math.max(0, match.index - 8), match.index)
    if (
      prefix.toLowerCase() === ';base64,' ||
      (run.length % 4 === 0 &&
        /[A-Z]/.test(run) &&
        /[a-z]/.test(run) &&
        /[0-9+/=]/.test(run) &&
        new Set(run.slice(0, 512)).size >= 12)
    ) {
      total += run.length
    }
  }
  return total
}

// Rough local estimate, adjustable through countTokens. Base64 and non-ASCII
// text tend to need more tokens per character than ordinary English prose.
export function estimate(text: string, bytes: number, encoded: number): number {
  const nonAsciiBytes = bytes - text.length
  return Math.ceil((bytes - encoded) / 4 + nonAsciiBytes / 4 + (encoded * 2) / 3)
}
