import { randomUUID } from 'node:crypto'
import { bearer, endpoint, readJson, type ClientOptions } from '../core/http.js'

export { AgentOSApiError } from '../core/http.js'

const publishedAppsPath = '/publishkit/published-apps'

interface SitePublicationState {
  status: 'PUBLISHED' | 'STAGED' | 'SUSPENDED'
  liveDeploymentId: string | null
  message: string | null
}

export interface PublishKitResult extends SitePublicationState {
  appId: string
  deploymentId: string
  url: string
}

export interface PublishKitInput {
  kind: 'static-site'
  appId?: string
  name: string
  directory: string
  idempotencyKey?: string
}

export interface PublishedApp extends SitePublicationState {
  appId: string
  name: string
  deploymentId: string
  url: string | null
}

export interface StaticSiteReviewInput {
  appId: string
  deploymentId: string
  version: string
  supportedLanguages: string[]
  name: string
  shortDescription: string
  categoryId: string
  iconAssetKey: string
  screenshotAssetKeys: string[]
  releaseNotes?: string
  chineseAlias?: string
  chineseDescription?: string
  websiteUrl?: string
  privacyUrl?: string
  supportUrl?: string
  idempotencyKey?: string
}

export interface StaticSiteReview {
  appId: string
  versionId: string
  deploymentId: string
  reviewStatus: string
}

function readReview(data: Record<string, unknown>, appId: string): StaticSiteReview {
  if (data.appId !== appId || typeof data.versionId !== 'string' || !data.versionId ||
      typeof data.deploymentId !== 'string' || !data.deploymentId ||
      typeof data.reviewStatus !== 'string' || !data.reviewStatus) throw new Error('Invalid review response')
  return { appId, versionId: data.versionId, deploymentId: data.deploymentId, reviewStatus: data.reviewStatus }
}

function validateAppId(appId: string) {
  if (!/^[1-9]\d{0,18}$/.test(appId) || BigInt(appId) > 9223372036854775807n) {
    throw new Error('Expected a valid appId returned by publish')
  }
}

function hasPublicationState(value: Partial<SitePublicationState>): boolean {
  if (value.status === 'PUBLISHED') return typeof value.liveDeploymentId === 'string' && value.liveDeploymentId.length > 0 && value.message === null
  if (value.liveDeploymentId !== null) return false
  if (value.status === 'SUSPENDED') return typeof value.message === 'string' && value.message.length > 0
  return value.status === 'STAGED' && value.message === null
}

function publishedApp(value: unknown): PublishedApp {
  const app = value as Partial<PublishedApp> | null
  if (!app || typeof app.appId !== 'string' || typeof app.name !== 'string' ||
      typeof app.deploymentId !== 'string' || (app.url !== null && typeof app.url !== 'string') ||
      !hasPublicationState(app)) throw new Error('Invalid published app')
  return app as PublishedApp
}

/** AgentOS PublishKit：静态站点打包与上传 */
export class PublishKitClient {
  constructor(private readonly options: ClientOptions) {}

  private async query(path: string) {
    const { data } = await readJson(endpoint(this.options.baseUrl, publishedAppsPath + path), {
      headers: { Authorization: 'Bearer ' + await bearer(this.options) },
    })
    return data
  }

  async list(): Promise<PublishedApp[]> {
    const apps = await this.query('')
    if (!Array.isArray(apps)) throw new Error('Invalid published app list')
    return apps.map(publishedApp)
  }

  async get(appId: string): Promise<PublishedApp> {
    validateAppId(appId)
    return publishedApp(await this.query('/' + appId))
  }

  async uploadReviewAsset(appId: string, type: 'ICON' | 'SCREENSHOT', file: Blob, filename: string): Promise<string> {
    validateAppId(appId)
    const body = new FormData()
    body.set('type', type)
    body.set('file', file, filename)
    const { data } = await readJson(endpoint(this.options.baseUrl, `${publishedAppsPath}/${appId}/assets`), {
      method: 'POST', headers: { Authorization: 'Bearer ' + await bearer(this.options) }, body,
    })
    if (typeof data.objectKey !== 'string' || !data.objectKey) throw new Error('Invalid review asset')
    return data.objectKey
  }

  async submitForReview(input: StaticSiteReviewInput): Promise<StaticSiteReview> {
    validateAppId(input.appId)
    const { appId, deploymentId, version, supportedLanguages, screenshotAssetKeys,
      releaseNotes, idempotencyKey, ...identity } = input
    const { data } = await readJson(endpoint(this.options.baseUrl, `${publishedAppsPath}/${appId}/submissions`), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await bearer(this.options), 'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey ?? deploymentId + ':' + version },
      body: JSON.stringify({ staticDeploymentId: deploymentId, version, supportedLanguages: supportedLanguages.join(', '),
        releaseNotes, screenshotAssetKeys, identity: { ...identity, englishDescription: identity.shortDescription } }),
    })
    return readReview(data, appId)
  }

  async getReview(appId: string, versionId: string): Promise<StaticSiteReview> {
    validateAppId(appId)
    validateAppId(versionId)
    return readReview(await this.query(`/${appId}/submissions/${versionId}`), appId)
  }

  async publish(input: PublishKitInput): Promise<PublishKitResult> {
    if (input.appId !== undefined) validateAppId(input.appId)
    const { archiveStaticSite } = await import('./static-site.js')
    const archive = await archiveStaticSite(input.directory)
    const requestKey = input.idempotencyKey ?? randomUUID()
    const body = new FormData()
    body.set('kind', input.kind)
    body.set('requestKey', requestKey)
    if (input.appId !== undefined) body.set('appId', input.appId)
    body.set('name', input.name)
    body.set('archive', new Blob([new Uint8Array(archive)]), 'site.zip')
    const url = endpoint(this.options.baseUrl, '/publishkit/static-deployments')
    const { data } = await readJson(url.href, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + await bearer(this.options),
        'Idempotency-Key': requestKey,
      },
      body,
      signal: AbortSignal.timeout(120000),
    }, 'Publish failed')
    const { appId, deploymentId, url: siteUrl } = data
    if (typeof appId !== 'string' || !appId || typeof deploymentId !== 'string' || !deploymentId ||
        typeof siteUrl !== 'string' || !siteUrl || !hasPublicationState(data)) {
      throw new Error('Invalid publish response')
    }
    return { ...data, appId, deploymentId, url: siteUrl } as PublishKitResult
  }
}

/** @deprecated 使用 {@link PublishKitClient} */
export const PublishClient = PublishKitClient
export type PublishResult = PublishKitResult
export type PublishInput = PublishKitInput
