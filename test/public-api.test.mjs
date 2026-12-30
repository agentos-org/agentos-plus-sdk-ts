import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { unzipSync } from 'fflate'
import * as agentOsPublish from 'agentos-plus-sdk-ts'
import * as staticSite from 'agentos-plus-sdk-ts/static-site'

test('deep publish-kit paths are not importable', async () => {
  for (const path of ['dist/publish-kit/static-site.js', 'publish-kit']) {
    await assert.rejects(import('agentos-plus-sdk-ts/' + path), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
  }
})

test('package subpaths export expected facades', () => {
  assert.equal(typeof staticSite.PublishKitClient, 'function')
  assert.equal(typeof agentOsPublish.PublishKitClient, 'function')
})

test('package root exports the AuthKit, UsageKit and RemoteKit clients', () => {
  assert.equal(typeof agentOsPublish.AuthKitClient, 'function')
  assert.equal(typeof agentOsPublish.UsageKitClient, 'function')
  assert.equal(typeof agentOsPublish.RemoteKitClient, 'function')
})

test('publish kit still validates, archives and uploads a repeatable snapshot', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agentos-publish-api-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const html = '<!doctype html><title>SDK test</title>'
  await writeFile(join(directory, 'index.html'), html)
  const result = { appId: 'app', deploymentId: 'deployment', url: 'https://example.invalid',
    status: 'PUBLISHED', liveDeploymentId: 'deployment', message: null }
  const archives = []
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.example.invalid/publishkit/static-deployments')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, 'Bearer test-token')
    assert.equal(options.headers['Idempotency-Key'], 'snapshot')
    assert.equal(options.body.get('requestKey'), 'snapshot')
    assert.equal(options.body.get('kind'), 'static-site')
    assert.equal(options.body.has('projectId'), false)
    assert.equal(options.body.get('name'), 'SDK test')
    const archive = new Uint8Array(await options.body.get('archive').arrayBuffer())
    const files = unzipSync(archive)
    assert.deepEqual(Object.keys(files), ['index.html'])
    assert.equal(new TextDecoder().decode(files['index.html']), html)
    archives.push(archive)
    return Response.json(result)
  })
  const client = new agentOsPublish.PublishKitClient({ baseUrl: 'https://api.example.invalid/', accessToken: 'test-token' })
  const input = { kind: 'static-site', name: 'SDK test', directory, idempotencyKey: 'snapshot' }
  assert.deepEqual(await client.publish(input), result)
  assert.deepEqual(await client.publish(input), result)
  assert.deepEqual(archives[0], archives[1])

  await rm(join(directory, 'index.html'))
  await assert.rejects(client.publish(input), /Missing index.html/)
  assert.equal(fetchMock.mock.callCount(), 2)
})

test('store submission stays outside the default SDK entry', () => {
  assert.equal(agentOsPublish.StoreClient, undefined)
  assert.equal(agentOsPublish.StoreSubmission, undefined)
  assert.equal(agentOsPublish.createAgentOsPublish, undefined)
  assert.equal(agentOsPublish.PublishClient, undefined)
  assert.equal(agentOsPublish.AgentStoreSdk, undefined)
})
