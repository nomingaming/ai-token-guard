import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

function run(input, ...args) {
  const result = spawnSync(process.execPath, ['bin/guard.mjs', ...args], {
    input,
    encoding: 'utf8',
  })
  assert.doesNotMatch(result.stdout + result.stderr, /secret-content/)
  return result
}

test('stdin accepts JSON and emits a redacted report', () => {
  const r = run('{"input":"secret-content","max_output_tokens":10}', '--context', '100')
  assert.equal(r.status, 0)
  assert.equal(JSON.parse(r.stdout).reservedTokens, 10)
  assert.equal(r.stderr, '')
})
test('CLI marks overflow for CI', () => {
  const r = run('{"input":"secret-content"}', '--context', '12', '--reserve', '11')
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stdout).status, 'over')
})
test('malformed JSON and bad flags return a usage error with no input or stack', () => {
  for (const args of [
    ['--context', '128'],
    ['--bad', 'secret-content'],
    ['--context', '-2'],
  ]) {
    const r = run('secret-content', ...args)
    assert.equal(r.status, 2)
    assert.equal(r.stdout, '')
    assert.doesNotMatch(r.stderr, /file:|SyntaxError/)
  }
})
