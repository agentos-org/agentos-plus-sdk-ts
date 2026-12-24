import { lstat, readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'

const extensions = new Set('html htm js mjs css json map webmanifest txt xml png jpg jpeg gif webp ico svg avif bmp mp4 webm ogg wav mp3 woff woff2 ttf otf wasm pdf'.split(' ').map(ext => '.' + ext))

function validPath(path: string): boolean {
  return Buffer.byteLength(path, 'utf8') <= 1024 && path.split('/').length <= 32
    && !/[\\:\u0000-\u001f\u007f-\u009f]/.test(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..')
}

/** Inspect a local snapshot before archiving it. Returns POSIX paths relative to the root. */
async function inspectStaticSite(directory: string): Promise<string[]> {
  if (!(await lstat(directory)).isDirectory())
    throw new Error('Expected a snapshot directory')

  const files: string[] = []
  let entries = 0
  async function visit(folder: string) {
    for (const entry of await readdir(join(directory, folder), { withFileTypes: true })) {
      if (entry.name === '.DS_Store') continue
      const path = folder ? folder + '/' + entry.name : entry.name
      if (++entries > 2000 || !validPath(path)) throw new Error('Invalid or excessive static site paths: ' + path)
      if (entry.isDirectory()) {
        await visit(path)
        continue
      }
      if (!entry.isFile() || !extensions.has(extname(entry.name).toLowerCase()))
        throw new Error('Unsupported static site entry: ' + path)
      files.push(path)
      if (files.length > 1000) throw new Error('Static site exceeds 1000 files')
    }
  }
  await visit('')
  if (!files.includes('index.html'))
    throw new Error('Missing index.html at the root of the static site')
  return files.sort()
}

/** @internal Archive inspected files with stable ZIP metadata for repeatable retries. */
export async function archiveStaticSite(directory: string): Promise<Uint8Array> {
  const { readFile } = await import('node:fs/promises')
  const { zipSync } = await import('fflate')
  const paths = await inspectStaticSite(directory)
  const entries: Record<string, Uint8Array> = {}
  let total = 0
  for (const path of paths) {
    const metadata = await lstat(join(directory, path))
    if (!metadata.isFile() || metadata.size > 25 * 1024 * 1024)
      throw new Error('Static site file exceeds limit: ' + path)
    const content = await readFile(join(directory, path))
    total += content.length
    if (paths.length > 1000 || content.length > 25 * 1024 * 1024 || total > 50 * 1024 * 1024)
      throw new Error('Static site exceeds file count or size limit')
    entries[path] = content
  }
  // ZIP stores local calendar fields, and fflate reads them with the local Date getters.
  return zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1) })
}
