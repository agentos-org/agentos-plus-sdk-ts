import assert from 'node:assert/strict'
import test from 'node:test'
import * as store from 'agentos-plus-sdk-ts/publish/store'

test('deep source paths are not importable', async () => {
  for (const path of ['index.js', 'client.js']) {
    await assert.rejects(import('agentos-plus-sdk-ts/publish/store/' + path), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
  }
})

test('store submission facade is exported from publish/store', () => {
  assert.equal(typeof store.StoreClient, 'function')
  assert.equal(typeof store.StoreSubmission, 'function')
  assert.equal(store.AuthClient, undefined)
  assert.equal(store.SessionManager, undefined)
  assert.equal(store.PublishKitClient, undefined)
})

test('preflight helpers are public; raw platform-version submit is not on AppsApi', () => {
  assert.equal(typeof store.runPreflight, 'function')
  assert.equal(typeof store.runPreflightForSubmission, 'function')
  assert.equal(typeof store.collectPreflightIssuesForSubmission, 'function')
  assert.equal(store.AppsApi.prototype.submitPlatformVersions, undefined)
  assert.equal(typeof store.DeveloperApi.prototype.setDisplayName, 'function')
  assert.equal(typeof store.DeveloperApi.prototype.setBundleIdPrefix, 'function')
  assert.equal(store.DeveloperApi.prototype.getAgentOsLinkStatus, undefined)
})
