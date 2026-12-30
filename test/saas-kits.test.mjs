import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { AgentOSApiError, AgentOSPlus } from 'agentos-plus-sdk-ts'

const baseUrl = 'https://plus.example/agentos-server/'
const clientId = 'my-app'
const tokens = { token_type: 'Bearer', access_token: 'access', refresh_token: 'refresh', expires_in: 7200 }
const prefix = '/agentos-server'
const ok = (data) => Response.json({ code: 200, data })

test('only subscription, quota and logout allow missing or null response data', async t => {
  const { authKit, usageKit } = new AgentOSPlus({ baseUrl, accessToken: 'fixture' })
  let payload
  t.mock.method(globalThis, 'fetch', async () => ok(payload))
  for (payload of [undefined, null]) {
    assert.equal(await usageKit.getSubscription(), null)
    assert.equal(await usageKit.getQuota(), null)
    assert.equal(await authKit.logout(), undefined)
  }

  const required = [
    () => authKit.getUserInfo(),
    () => usageKit.getBalance(),
    () => usageKit.getUsageSummary(),
    () => usageKit.listUsageRecords(),
    () => usageKit.listTransactions(),
    () => usageKit.getSavingsSummary(),
    () => usageKit.listSavingsRecords(),
  ]
  for (payload of [undefined, null, false, []]) {
    for (const request of required) {
      await assert.rejects(request(), { name: 'AgentOSApiError', status: 200, code: 'INVALID_RESPONSE' })
    }
  }
})

test('browser callback binds the original state, verifier and redirect URI; refresh rotates credentials', async t => {
  let session
  const sdk = new AgentOSPlus({ baseUrl, clientId, accessToken: () => session.access_token })
  const auth = sdk.authKit
  const redirectUri = 'https://example.test/callback'
  const login = auth.getAuthorizationUrl({ redirectUri })
  const authorization = new URL(login.url)
  assert.equal(authorization.pathname, prefix + '/oauth2/authorize')
  assert.equal(authorization.searchParams.get('state'), login.state)
  assert.equal(authorization.searchParams.get('code_challenge'),
    createHash('sha256').update(login.codeVerifier).digest('base64url'))
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(authorization.searchParams.has('code_verifier'), false)
  assert.notEqual(auth.getAuthorizationUrl({ redirectUri }).state, login.state)
  const request = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname.endsWith('/oauth2/token')) {
      assert.equal(init.method, 'POST')
      assert.equal(init.body.get('client_id'), clientId)
      if (init.body.get('grant_type') === 'refresh_token') {
        assert.equal(init.body.get('refresh_token'), 'refresh')
        return Response.json({ ...tokens, access_token: 'next', refresh_token: 'rotated' })
      }
      assert.equal(init.body.get('grant_type'), 'authorization_code')
      assert.equal(init.body.get('code_verifier'), login.codeVerifier)
      assert.equal(init.body.get('code'), 'code')
      assert.equal(init.body.get('redirect_uri'), redirectUri)
      return Response.json(tokens)
    }
    assert.equal(init.headers.Authorization, 'Bearer next')
    return ok(url.pathname.endsWith('/user/info') ? { sub: 'user' } : null)
  })
  await assert.rejects(auth.exchangeCode(redirectUri + '?code=code&state=wrong', login), /state/)
  assert.equal(request.mock.callCount(), 0)
  session = await auth.exchangeCode(redirectUri + '?code=code&state=' + login.state, login)
  session = await auth.refreshToken(session.refresh_token)
  assert.equal(session.refresh_token, 'rotated')
  assert.deepEqual(await auth.getUserInfo(), { sub: 'user' })
  await auth.logout()
})

test('device grant retries pending and stops on success, expiry or cancellation', async t => {
  const auth = new AgentOSPlus({ baseUrl, clientId }).authKit
  let polls = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname.endsWith('device_authorization')) {
      assert.equal(init.body.get('scope'), 'agentos.read agentos.write')
      return Response.json({ device_code: 'device', user_code: 'USER', verification_uri: baseUrl,
        verification_uri_complete: baseUrl + '?user_code=USER', expires_in: 30, interval: 1 })
    }
    assert.equal(init.body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code')
    assert.equal(init.body.get('device_code'), 'device')
    if (++polls === 1) return Response.json({ error: 'authorization_pending' }, { status: 400 })
    return Response.json(tokens)
  })
  const device = await auth.requestDeviceCode()
  await assert.rejects(auth.pollDeviceToken({ ...device, expiresAt: 0 }), { code: 'expired_token' })
  await assert.rejects(auth.pollDeviceToken(device, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(await auth.pollDeviceToken(device), tokens)
  assert.equal(polls, 2)
})

test('usage routes preserve decimals, empty quotas, pagination and business errors', async t => {
  const kit = new AgentOSPlus({ baseUrl, accessToken: 'token' }).usageKit
  let path
  let params
  let result
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer token')
    assert.equal(url.pathname, prefix + '/api/v1/' + path)
    assert.deepEqual(Object.fromEntries(url.searchParams), params)
    return result
  })
  for (const [method, route, query, data] of [
    ['getSubscription', 'subscription-plans/current', {}, null],
    ['getQuota', 'subscription-plans/current/usage', {}, null],
    ['getBalance', 'balance', {}, { availableBalance: '99999999999999.001' }],
    ['getUsageSummary', 'users/current/usage/summary', {}, { todayAmount: '0.01' }],
    ['getSavingsSummary', 'users/current/usage/savings/summary', {}, { todaySavings: '0' }],
    ['listUsageRecords', 'users/current/usage', { startDate: '2026-01-01', pageNum: 2 }, { contentData: [] }],
    ['listSavingsRecords', 'users/current/usage/savings', { pageSize: 100 }, { contentData: [] }],
    ['listTransactions', 'balance/transactions', { type: 0, startTime: '2026-01-01' }, { contentData: [] }],
  ]) {
    path = route
    params = Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)]))
    result = ok(data)
    assert.deepEqual(await kit[method](query), data)
  }
  path = 'balance'
  params = {}
  result = Response.json({ code: 403, msg: 'denied' })
  await assert.rejects(kit.getBalance(), { code: 403, status: 200 })
})

test('published apps use scoped bearer queries and preserve string IDs and error status', async t => {
  const kit = new AgentOSPlus({ baseUrl, accessToken: 'mine' }).publishKit
  const app = { appId: '9223372036854775807', deploymentId: 'd', name: 'Example', url: null, status: 'STAGED', liveDeploymentId: null, message: null }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.Authorization, 'Bearer mine')
    if (url.pathname === prefix + '/publishkit/published-apps') return Response.json([app])
    if (url.pathname === prefix + '/publishkit/published-apps/' + app.appId) return Response.json(app)
    return Response.json({ error: 'not found' }, { status: 404 })
  })
  assert.deepEqual(await kit.list(), [app])
  assert.deepEqual(await kit.get(app.appId), app)
  await assert.rejects(kit.get('1'), e => e instanceof AgentOSApiError && e.status === 404)
  await assert.rejects(kit.get('9223372036854775808'), /valid appId/)
  assert.equal(fetch.mock.callCount(), 3)
})
