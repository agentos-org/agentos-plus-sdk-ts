import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { AgentOSApiError, PublishKitClient } from 'agentos-plus-sdk-ts/publish'

test('creates without appId and updates by appId', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'publish-sdk-'))
  await writeFile(join(directory, 'index.html'), '<h1>publish test</h1>')
  const received = []
  let status = 200
  const server = createServer(async (req, res) => {
    const body = await new Request('http://localhost' + req.url, {
      method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: 'half',
    }).formData()
    received.push({ body, key: req.headers['idempotency-key'], auth: req.headers.authorization, path: req.url })
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(status === 200
      ? { appId: '123', deploymentId: 'deployment-' + received.length, url: 'https://site.example.net', status: 'PUBLISHED', liveDeploymentId: 'deployment-' + received.length, message: null }
      : { error: 'conflict' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const client = new PublishKitClient({ baseUrl: `http://127.0.0.1:${server.address().port}/agentos-server/`, accessToken: 'fixture' })
    const input = { kind: 'static-site', name: '我的网页', directory, idempotencyKey: 'snapshot-1' }
    const first = await client.publish(input)
    assert.equal(first.appId, '123')
    assert.equal(received[0].path, '/agentos-server/publishkit/static-deployments')
    assert.equal(received[0].auth, 'Bearer fixture')
    assert.equal(received[0].key, 'snapshot-1')
    assert.equal(received[0].body.get('requestKey'), 'snapshot-1')
    assert.equal(received[0].body.has('appId'), false)
    assert.equal(received[0].body.has('projectId'), false)
    const firstArchive = new Uint8Array(await received[0].body.get('archive').arrayBuffer())
    await client.publish(input)
    assert.deepEqual(new Uint8Array(await received[1].body.get('archive').arrayBuffer()), firstArchive)
    assert.equal(received[1].key, 'snapshot-1')
    assert.equal(received[1].body.get('requestKey'), 'snapshot-1')
    await client.publish({ ...input, appId: first.appId, idempotencyKey: 'snapshot-2' })
    assert.equal(received[2].body.get('appId'), '123')
    assert.equal(received[2].body.get('requestKey'), 'snapshot-2')
    assert.equal(received[2].body.has('projectId'), false)
    for (const appId of ['', '0', '-1', '9223372036854775808'])
      await assert.rejects(client.publish({ ...input, appId }), /valid appId/)
    assert.equal(received.length, 3)
    await client.publish({ ...input, idempotencyKey: undefined })
    assert.match(received[3].key, /^[0-9a-f-]{36}$/)
    assert.equal(received[3].body.get('requestKey'), received[3].key)
    status = 409
    await assert.rejects(client.publish({ ...input, appId: first.appId }), error => {
      assert.ok(error instanceof AgentOSApiError)
      assert.equal(error.status, 409)
      assert.equal(error.code, 'conflict')
      assert.match(error.message, /409.*conflict/)
      return true
    })
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})

test('review assets, submission and status use the published site routes', async t => {
  const kit = new PublishKitClient({ baseUrl: 'https://example.test/plus', accessToken: 'fixture' })
  const site = '/plus/publishkit/published-apps/123'
  const review = { appId: '123', deploymentId: 'deployment', versionId: '456', reviewStatus: 'PENDING' }
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([init.method ?? 'GET', url.pathname])
    if (url.pathname === site + '/assets') return Response.json({ objectKey: 'icon' })
    return Response.json(review)
  })
  const icon = await kit.uploadReviewAsset('123', 'ICON', new Blob(['image']), 'icon.png')
  assert.deepEqual(await kit.submitForReview({
    appId: '123', deploymentId: 'deployment', version: '1.0.0', supportedLanguages: ['English'],
    name: 'Test', shortDescription: 'Test', categoryId: '1', iconAssetKey: icon, screenshotAssetKeys: ['shot'],
  }), review)
  assert.deepEqual(await kit.getReview('123', '456'), review)
  assert.deepEqual(requests, [
    ['POST', site + '/assets'],
    ['POST', site + '/submissions'],
    ['GET', site + '/submissions/456'],
  ])
})

test('publish and query share HTTP errors even when the gateway returns plain text', async t => {
  const client = new PublishKitClient({ baseUrl: 'https://example.test', accessToken: 'fixture' })
  t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 503 }))
  const input = { kind: 'static-site', name: 'demo', directory: './examples/web-demo/site' }
  for (const request of [() => client.publish(input), () => client.list()]) {
    await assert.rejects(request(), error => {
      assert.ok(error instanceof AgentOSApiError)
      assert.equal(error.status, 503)
      assert.equal(error.code, 503)
      return true
    })
  }
})

test('suspended publishes and queries return the hold and the selected version after restoration', async t => {
  const kit = new PublishKitClient({ baseUrl: 'https://example.test', accessToken: 'fixture' })
  const app = { appId: '123', name: 'site', deploymentId: 'new', url: 'https://site.example.test',
    status: 'SUSPENDED', liveDeploymentId: null, message: '网页已下架，请联系管理员恢复上线。' }
  t.mock.method(globalThis, 'fetch', async url => Response.json(String(url).endsWith('/published-apps') ? [app] : app))
  const saved = await kit.publish({ kind: 'static-site', name: 'site', directory: './examples/web-demo/site' })
  assert.equal(saved.status, 'SUSPENDED')
  assert.equal(saved.message, app.message)
  assert.deepEqual(await kit.get('123'), app)
  assert.deepEqual(await kit.list(), [app])
  Object.assign(app, { status: 'PUBLISHED', liveDeploymentId: 'previous', message: null })
  assert.deepEqual(await kit.get('123'), app)
})
