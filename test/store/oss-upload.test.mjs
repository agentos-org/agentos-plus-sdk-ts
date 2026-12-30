import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { HttpClient } from '../../dist/publish-kit/store/http/client.js'
import { uploadViaPresignedMultipart } from '../../dist/publish-kit/store/upload/transport/presigned.js'

test('OSS 分片上传不携带 AgentOS 令牌', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'store-oss-'))
  const filePath = join(dir, 'part.bin')
  await writeFile(filePath, Buffer.alloc(8, 1))
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const headers = new Headers(init.headers)
    seen.push({ url: String(url), auth: headers.get('Authorization') })
    if (String(url).includes('/multipart/init')) {
      return new Response(JSON.stringify({ uploadId: 'up-1', partSize: 8, partCount: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (String(url).includes('/presign')) {
      return new Response(JSON.stringify({ url: 'https://oss.example/part', headers: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (String(url) === 'https://oss.example/part') {
      return new Response(null, { status: 200, headers: { etag: '"abc"' } })
    }
    return new Response(null, { status: 204 })
  })
  const http = new HttpClient({
    config: {
      baseUrl: 'https://agentos.example/agentos-server',
      accessToken: 'agentos-token',
    },
  })
  await uploadViaPresignedMultipart(
    http,
    { uploadSessionId: '11111111-1111-1111-1111-111111111111', objectKey: 'k', method: 'ALIYUN_OSS_PRESIGNED_MULTIPART' },
    filePath,
    8,
  )
  const ossPut = seen.find((item) => item.url === 'https://oss.example/part')
  assert.ok(ossPut)
  assert.equal(ossPut.auth, null)
  assert.ok(seen.some((item) => item.url.includes('/publishkit/files/') && item.auth === 'Bearer agentos-token'))
})
