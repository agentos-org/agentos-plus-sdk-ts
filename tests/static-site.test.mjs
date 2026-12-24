import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { archiveStaticSite } from '../dist/publish-kit/static-site.js'

test('the same multi-file snapshot produces identical ZIP bytes across time zones', async (t) => {
  const site = await mkdtemp(join(tmpdir(), 'publish-timezones-'))
  t.after(() => rm(site, { recursive: true, force: true }))
  await writeFile(join(site, 'index.html'), '<title>hello</title>')
  await mkdir(join(site, '资源'))
  await writeFile(join(site, '资源', '说明.txt'), 'hello')

  const script = `
    import { archiveStaticSite } from './dist/publish-kit/static-site.js'
    process.stdout.write(await archiveStaticSite(process.argv[1]))
  `
  const [utc, shanghai, losAngeles] = ['UTC', 'Asia/Shanghai', 'America/Los_Angeles'].map(TZ =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script, site], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, TZ },
    })
  )
  assert.deepEqual(shanghai, utc)
  assert.deepEqual(losAngeles, utc)
  assert.deepEqual(Object.keys(unzipSync(utc)).sort(), ['index.html', '资源/说明.txt'])
})

test('rejects symlinks, unsupported server code, and a missing entry', async () => {
 const root = await mkdtemp(join(tmpdir(),'publish-paths-'))
 try {
  await writeFile(join(root,'index.html'),'hello'); await mkdir(join(root,'a'))
  await symlink(join(root,'index.html'),join(root,'a/link.html'))
  await assert.rejects(archiveStaticSite(root),/Unsupported/)
  await rm(join(root,'a/link.html')); await writeFile(join(root,'a/server.php'),'server code')
  await assert.rejects(archiveStaticSite(root),/Unsupported/)
  await rm(join(root,'a/server.php')); await rm(join(root,'index.html'))
  await assert.rejects(archiveStaticSite(root),/Missing index/)
 } finally { await rm(root,{recursive:true,force:true}) }
})
