import assert from 'node:assert/strict'
import test from 'node:test'
import { createStoreConfig } from 'agentos-plus-sdk-ts/publish/store'

test('统一配置保留网关前缀并去掉末尾斜杠', () => {
  const config = createStoreConfig({
    baseUrl: 'https://www.agent-os.net/agentos-server/',
    accessToken: 'token',
  })
  assert.equal(config.baseUrl, 'https://www.agent-os.net/agentos-server')
})

test('缺少 baseUrl 或 accessToken 时抛出', () => {
  assert.throws(() => createStoreConfig({ baseUrl: '  ', accessToken: 'token' }), /baseUrl/)
  assert.throws(() => createStoreConfig({ baseUrl: 'https://example.test/agentos-server', accessToken: '' }), /accessToken/)
})

test('拒绝旧商店配置', () => {
  assert.throws(
    () => createStoreConfig({
      baseUrl: 'https://example.test/agentos-server',
      accessToken: 'token',
      appName: 'legacy',
    }),
    /新旧配置不能同时使用/,
  )
})
