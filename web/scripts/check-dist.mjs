import { lstat, readdir, readFile } from 'node:fs/promises'
import { allowed, source } from './sync-data.mjs'

const dist = new URL('../dist/', import.meta.url)
const assets = new Set()
const secretPattern = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{25,}|AIza[A-Za-z0-9_-]{35}|AKIA[A-Z0-9]{16})\b/
async function scan(dir, prefix = '') {
  for (const name of await readdir(dir)) {
    const path = prefix + name
    const url = new URL(path, dist)
    const entry = await lstat(url)
    if (entry.isDirectory() && ['data', 'assets'].includes(path)) {
      await scan(url, path + '/')
      continue
    }
    const publicData = allowed.includes(path.replace(/^data\//, '')) && path.startsWith('data/')
    if (!entry.isFile() || !(path === 'index.html' || /^assets\/index-[\w-]+\.(js|css)$/.test(path) || publicData)) {
      throw new Error('Unexpected artifact: ' + path)
    }
    const bytes = await readFile(url)
    if (secretPattern.test(bytes.toString('utf-8'))) throw new Error('Secret pattern in ' + path)
    if (publicData && !bytes.equals(await readFile(new URL(name, source)))) throw new Error('Data mismatch: ' + path)
    assets.add(path)
  }
}
await scan(dist)
for (const filename of allowed) {
  if (!assets.has('data/' + filename)) throw new Error('Public data missing: ' + filename)
}
const html = await readFile(new URL('index.html', dist), 'utf-8')
const base = process.env.VITE_BASE_PATH || '/'
const scripts = [...assets].filter(path => path.endsWith('.js'))
const styles = [...assets].filter(path => path.endsWith('.css'))
if (!scripts.length || !styles.length || ![...scripts, ...styles].every(path => html.includes('"' + base + path + '"'))) {
  throw new Error('Asset base path mismatch')
}
console.log('Verified ' + assets.size + ' files, ' + allowed.length + ' public JSON files and asset base path ' + base)
