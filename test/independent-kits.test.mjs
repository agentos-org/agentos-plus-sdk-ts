import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { AgentOSApiError, AgentOSPlus } from 'agentos-plus-sdk-ts'
import { AuthKitClient } from 'agentos-plus-sdk-ts/auth'
import { PublishKitClient } from 'agentos-plus-sdk-ts/publish'
import { UsageKitClient } from 'agentos-plus-sdk-ts/usage'
import { RemoteKitClient } from 'agentos-plus-sdk-ts/remote'
import * as legacy from 'agentos-plus-sdk-ts/static-site'

const kits = { auth: AuthKitClient, publish: PublishKitClient, usage: UsageKitClient, remote: RemoteKitClient }
const baseUrl = 'https://saas.example.test'

test('every public entry exports the same API error class', async () => {
  for (const path of [...Object.keys(kits), 'static-site']) {
    const kit = await import('agentos-plus-sdk-ts/' + path)
    assert.equal(kit.AgentOSApiError, AgentOSApiError)
  }
})

test('each subpath loads only its own kit, without loading the ZIP library on import', () => {
  for (const [kit, Client] of Object.entries(kits)) {
    // A fresh ESM loader sees transitive imports even when no constructor has run.
    const loader = `
      export async function resolve(specifier, context, next) {
        const result = await next(specifier, context)
        const kit = /\\/dist\\/(auth|publish|usage|remote)-kit\\//.exec(result.url)?.[1]
        if ((kit && kit !== ${JSON.stringify(kit)}) || result.url.includes('/dist/publish-kit/store') ||
            ['fflate', 'tar-stream', 'zip-stream', '@napi-rs/keyring'].includes(specifier)) {
          throw new Error('Unexpected dependency: ' + result.url)
        }
        return result
      }`
    const run = `import { ${Client.name} } from 'agentos-plus-sdk-ts/${kit}';
      new ${Client.name}({ baseUrl: 'https://example.test', accessToken: 'existing' })`
    execFileSync(process.execPath, ['--no-warnings', '--experimental-loader',
      'data:text/javascript,' + encodeURIComponent(loader), '--input-type=module', '-e', run])
  }
  assert.equal(legacy.PublishKitClient, PublishKitClient)
})

test('unified client lazily creates one instance per kit and per client', () => {
  const sdk = new AgentOSPlus({ baseUrl })
  for (const [name, Client] of Object.entries(kits)) {
    assert.equal(Object.values(sdk).some(value => value instanceof Client), false)
    assert.ok(sdk[name + 'Kit'] instanceof Client)
    assert.equal(sdk[name + 'Kit'], sdk[name + 'Kit'])
    assert.notEqual(sdk[name + 'Kit'], new AgentOSPlus({ baseUrl })[name + 'Kit'])
  }
})

test('standalone clients use the application token provider per request without clientId', async t => {
  let current = 'first'
  const options = { baseUrl, accessToken: async () => current }
  const auth = new AuthKitClient(options)
  const usage = new UsageKitClient(options)
  const publish = new PublishKitClient(options)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer ' + current)
    return Response.json(url.pathname.endsWith('apps') ? [] : { code: 200, data: {} })
  })
  await auth.getUserInfo()
  current = 'rotated'
  await usage.getQuota()
  await publish.list()
  await auth.logout()
  assert.throws(() => auth.getAuthorizationUrl({ redirectUri: baseUrl }), /clientId/)
  await assert.rejects(auth.refreshToken('refresh'), /clientId/)
  await assert.rejects(new UsageKitClient({ baseUrl }).getBalance(), /access token/)
})
