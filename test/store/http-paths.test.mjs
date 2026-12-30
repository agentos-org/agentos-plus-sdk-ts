import assert from 'node:assert/strict'
import test from 'node:test'
import { AuthError, mapStorePath, StoreClient } from 'agentos-plus-sdk-ts/publish/store'

test('业务路径映射到统一发布接口', () => {
  assert.equal(mapStorePath('/dev/auth/me'), '/publishkit/developer')
  assert.equal(mapStorePath('/dev/apps/platform-versions/review-status'), '/publishkit/apps/review-status')
  assert.equal(mapStorePath('/dev/apps/12/platforms/WEB/oauth-secret'), '/publishkit/apps/12/web-oauth/secret')
  assert.equal(mapStorePath('/dev/files/upload-session'), '/publishkit/files/upload-session')
  assert.equal(mapStorePath('/categories'), '/publishkit/categories')
})

test('拒绝绝对 URL 和未映射路径', () => {
  assert.throws(() => mapStorePath('https://evil.example/steal'), /绝对 URL/)
  assert.throws(() => mapStorePath('/dev/sdk/auth/token'), /未映射/)
})

test('每次请求读取最新令牌，401 不触发商店登录', async (t) => {
  let token = 'first'
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push({ url: String(url), auth: init.headers.get('Authorization') })
    return new Response(JSON.stringify({ error: '未登录或登录已失效', code: 401 }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  const store = new StoreClient({
    baseUrl: 'https://agentos.example/agentos-server',
    accessToken: () => token,
  })
  await assert.rejects(() => store.developer.getMe(), (err) => {
    assert.equal(err instanceof AuthError, true)
    assert.equal(err.category, 'reauth_required')
    assert.equal(err.code, '401')
    assert.match(err.message, /未登录|登录/)
    return true
  })
  token = 'second'
  await assert.rejects(() => store.apps.listApps(), /未登录|登录/)
  store.dispose()
  assert.equal(seen[0].url, 'https://agentos.example/agentos-server/publishkit/developer')
  assert.equal(seen[0].auth, 'Bearer first')
  assert.equal(seen[1].auth, 'Bearer second')
})

test('空响应体或无法解析的 401 仍返回重新登录提示', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('/apps')) {
      return new Response('not-json', { status: 401 })
    }
    return new Response(null, {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
    })
  })
  const store = new StoreClient({
    baseUrl: 'https://agentos.example/agentos-server',
    accessToken: 'expired',
  })
  await assert.rejects(() => store.developer.getMe(), (err) => {
    assert.equal(err instanceof AuthError, true)
    assert.equal(err.category, 'reauth_required')
    assert.equal(err.code, '401')
    assert.equal(err.message, '未登录或登录已失效，请刷新令牌或重新登录')
    return true
  })
  await assert.rejects(() => store.apps.listApps(), (err) => {
    assert.equal(err instanceof AuthError, true)
    assert.equal(err.message, '未登录或登录已失效，请刷新令牌或重新登录')
    return true
  })
  store.dispose()
})

test('资料不全不打开设置页', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ displayName: null, bundleIdPrefix: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }))
  const store = new StoreClient({
    baseUrl: 'https://agentos.example/agentos-server',
    accessToken: 'token',
  })
  await assert.rejects(() => store.developer.assertProfileComplete(), (err) => {
    assert.equal(err.code, 'DEVELOPER_PROFILE_INCOMPLETE')
    assert.equal(err.actionUrl, undefined)
    return true
  })
  store.dispose()
})

test('Web 同步失败映射为 AGENTOS_SYNC_FAILED', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    error: 'Web 应用同步失败，请稍后重试',
    code: 'AGENTOS_SYNC_FAILED',
  }), {
    status: 502,
    headers: { 'Content-Type': 'application/json' },
  }))
  const store = new StoreClient({
    baseUrl: 'https://agentos.example/agentos-server',
    accessToken: 'token',
  })
  await assert.rejects(
    () => store.webOAuth.updateCallback(12, { callbackUrl: ['https://example.com/oauth/callback'] }),
    (err) => err.code === 'AGENTOS_SYNC_FAILED' && err.actionUrl === undefined,
  )
  store.dispose()
})

test('204 与数组响应按成功处理', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('/cancel-review')) {
      return new Response(null, { status: 204 })
    }
    return new Response(JSON.stringify([{ id: 1, name: 'Tools', englishName: 'Tools', slug: 'tools' }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  const store = new StoreClient({
    baseUrl: 'https://agentos.example/agentos-server',
    accessToken: 'token',
  })
  const categories = await store.apps.listCategories()
  assert.equal(categories[0].slug, 'tools')
  await store.apps.cancelReview(12)
  store.dispose()
})
