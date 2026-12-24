import { randomUUID } from 'node:crypto'
import { bearer, endpoint, readJson, type ClientOptions } from '../core/http.js'

export { AgentOSApiError } from '../core/http.js'

export interface PublishKitResult {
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

export interface PublishedApp {
  appId: string
  name: string
  deploymentId: string
  url: string | null
  status: 'PUBLISHED' | 'STAGED'
}

function validateAppId(appId: string) {
  if (!/^[1-9]\d{0,18}$/.test(appId) || BigInt(appId) > 9223372036854775807n) {
    throw new Error('Expected a valid appId returned by publish')
  }
}

function publishedApp(value: unknown): PublishedApp {
  const app = value as Partial<PublishedApp> | null
  if (!app || typeof app.appId !== 'string' || typeof app.name !== 'string' ||
      typeof app.deploymentId !== 'string' || (app.url !== null && typeof app.url !== 'string') ||
      (app.status !== 'STAGED' && app.status !== 'PUBLISHED')) throw new Error('Invalid published app')
  return app as PublishedApp
}

/** AgentOS PublishKit：静态站点打包与上传 */
export class PublishKitClient {
  constructor(private readonly options: ClientOptions) {}

  private async query(path: string) {
    const { data } = await readJson(endpoint(this.options.baseUrl, '/api/publish/v1/apps' + path), {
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

  async publish(input: PublishKitInput): Promise<PublishKitResult> {
    if (input.appId !== undefined) validateAppId(input.appId)
    const { archiveStaticSite } = await import('./static-site.js')
    const archive = await archiveStaticSite(input.directory)
    const body = new FormData()
    body.set('kind', input.kind)
    if (input.appId !== undefined) body.set('appId', input.appId)
    body.set('name', input.name)
    body.set('archive', new Blob([new Uint8Array(archive)]), 'site.zip')
    const url = endpoint(this.options.baseUrl, '/api/publish/v1/deployments')
    const { data } = await readJson(url.href, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + await bearer(this.options),
        'Idempotency-Key': input.idempotencyKey ?? randomUUID(),
      },
      body,
      signal: AbortSignal.timeout(120000),
    }, 'Publish failed')
    const { appId, deploymentId, url: siteUrl } = data
    if (typeof appId !== 'string' || !appId || typeof deploymentId !== 'string' || !deploymentId ||
        typeof siteUrl !== 'string' || !siteUrl) {
      throw new Error('Invalid publish response')
    }
    return { ...data, appId, deploymentId, url: siteUrl }
  }
}

/** @deprecated 使用 {@link PublishKitClient} */
export const PublishClient = PublishKitClient
export type PublishResult = PublishKitResult
export type PublishInput = PublishKitInput
