// Compile the published declarations without ambient @types/node.
import { AgentOSPlus } from 'agentos-plus-sdk-ts'
import { AuthKitClient } from 'agentos-plus-sdk-ts/auth'
import { PublishKitClient } from 'agentos-plus-sdk-ts/publish'
import { RemoteKitClient } from 'agentos-plus-sdk-ts/remote'
import { UsageKitClient, type Balance } from 'agentos-plus-sdk-ts/usage'
import { PublishKitClient as LegacyPublishKitClient } from 'agentos-plus-sdk-ts/static-site'

const options = { baseUrl: 'https://saas.example.test', accessToken: 'fixture' }
const sdk = new AgentOSPlus(options)
const publish: LegacyPublishKitClient = new PublishKitClient(options)
const balance: Promise<Balance> = new UsageKitClient(options).getBalance()
const auth: AuthKitClient = sdk.authKit
const remote: RemoteKitClient = sdk.remoteKit
