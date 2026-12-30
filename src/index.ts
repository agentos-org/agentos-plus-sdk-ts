import { AuthKitClient, type AuthOptions } from './auth-kit/index.js'
import { PublishKitClient } from './publish-kit/index.js'
import { RemoteKitClient } from './remote-kit/index.js'
import { UsageKitClient } from './usage-kit/index.js'

export * from './auth-kit/index.js'
export { AgentOSApiError, type ClientOptions } from './core/http.js'
export { PublishKitClient, type PublishKitInput, type PublishKitResult, type PublishedApp, type StaticSiteReviewInput, type StaticSiteReview } from './publish-kit/index.js'
export { RemoteKitClient } from './remote-kit/index.js'
export * from './usage-kit/index.js'

export class AgentOSPlus {
  private auth?: AuthKitClient
  private publish?: PublishKitClient
  private usage?: UsageKitClient
  private remote?: RemoteKitClient

  constructor(private readonly options: AuthOptions) {}

  get authKit() {
    return this.auth ??= new AuthKitClient(this.options)
  }

  get publishKit() {
    return this.publish ??= new PublishKitClient(this.options)
  }

  get usageKit() {
    return this.usage ??= new UsageKitClient(this.options)
  }

  get remoteKit() {
    return this.remote ??= new RemoteKitClient(this.options)
  }
}
