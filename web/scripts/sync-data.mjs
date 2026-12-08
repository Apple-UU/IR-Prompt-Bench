import { fileURLToPath } from "node:url"
import { copyFile, lstat, mkdir, rm } from 'node:fs/promises'

export const allowed = ['theories.json', 'cases.json', 'paper_baseline.json', 'prompts.json', 'benchmark_runs.json']
export const source = new URL('../../data/', import.meta.url)

const generated = new URL('../public/data', import.meta.url)
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const publicDirectory = new URL('../public/', import.meta.url)
  await mkdir(publicDirectory, { recursive: true })
  if ((await lstat(publicDirectory)).isSymbolicLink()) throw new Error('Public directory must not be a symlink')
  await rm(generated, { recursive: true, force: true })
  await mkdir(generated)
  for (const filename of allowed) {
    const input = new URL(filename, source)
    if (!(await lstat(input)).isFile()) throw new Error('Expected a regular file: ' + filename)
    await copyFile(input, new URL('../public/data/' + filename, import.meta.url))
  }
}
