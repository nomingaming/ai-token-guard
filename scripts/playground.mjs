import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'

const template = await readFile('examples/playground.html', 'utf8')
const license = await readFile('LICENSE', 'utf8')
const marker = '/*BUNDLED_GUARD*/'
if (template.split(marker).length !== 2) throw new Error('Missing or ambiguous bundle marker')
const { outputFiles } = await build({
  entryPoints: ['dist/analyze.js'],
  bundle: true,
  format: 'iife',
  globalName: 'TokenGuard',
  minify: true,
  write: false,
  target: 'es2022',
})
await writeFile(
  'playground.html',
  template.replace(marker, () => `/*!\n${license}*/\n${outputFiles[0].text}`),
)
console.log('Open playground.html in a browser. It works offline.')
