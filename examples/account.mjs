// Run from the SDK checkout after pnpm build.
import { AuthKitClient } from 'agentos-plus-sdk-ts/auth'
import { UsageKitClient } from 'agentos-plus-sdk-ts/usage'
import { PublishKitClient } from 'agentos-plus-sdk-ts/publish'

const baseUrl = process.env.AGENTOS_BASE_URL
const clientId = process.env.AGENTOS_CLIENT_ID
let accessToken = process.env.AGENTOS_ACCESS_TOKEN
if (!baseUrl || (!accessToken && !clientId)) {
  throw new Error('请设置 AGENTOS_BASE_URL，并提供 AGENTOS_ACCESS_TOKEN 或设备授权模式的 AGENTOS_CLIENT_ID')
}

const options = { baseUrl, accessToken: () => accessToken }
const auth = new AuthKitClient({ ...options, clientId })
const usage = new UsageKitClient(options)
const publish = new PublishKitClient(options)
if (!accessToken) {
  const device = await auth.requestDeviceCode()
  console.log('请在浏览器打开', device.verification_uri_complete)
  const session = await auth.pollDeviceToken(device)
  accessToken = session.access_token
}

console.log('当前用户', (await auth.getUserInfo()).name)
console.log('套餐额度', await usage.getQuota())
console.log('账户余额', await usage.getBalance())
console.log('消费汇总', await usage.getUsageSummary())
const apps = await publish.list()
console.log('静态站点', apps)
if (apps.length) console.log('成品详情', await publish.get(apps[0].appId))
