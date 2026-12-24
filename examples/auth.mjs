import { createServer } from 'node:http'
import { AuthKitClient } from 'agentos-plus-sdk-ts/auth'

const [mode = 'device', ...flags] = process.argv.slice(2)
if (!['device', 'browser'].includes(mode) || flags.some(flag => !['--refresh', '--logout'].includes(flag))) {
  throw new Error('用法：pnpm demo:auth [device|browser] [--refresh] [--logout]')
}
const { AGENTOS_BASE_URL: baseUrl, AGENTOS_CLIENT_ID: clientId } = process.env
if (!baseUrl || !clientId) throw new Error('请设置 AGENTOS_BASE_URL 和 AGENTOS_CLIENT_ID')

let session
const auth = new AuthKitClient({ baseUrl, clientId, accessToken: () => session.access_token })
if (mode === 'device') {
  const device = await auth.requestDeviceCode()
  console.log('请在浏览器打开', device.verification_uri_complete)
  session = await auth.pollDeviceToken(device)
} else {
  session = await browserLogin()
}

if (flags.includes('--refresh')) {
  session = await auth.refreshToken(session.refresh_token)
  console.log('已更新本次会话的令牌')
}
const user = await auth.getUserInfo()
console.log('当前用户', user.name, user.sub)
if (flags.includes('--logout')) {
  await auth.logout()
  session = undefined
  console.log('已退出本次登录会话')
}

async function browserLogin() {
  // 在此 OAuth client 下登记相同的 loopback 回调地址。
  const redirectUri = 'http://127.0.0.1:43831/callback'
  const request = auth.getAuthorizationUrl({ redirectUri })
  const server = createServer()
  try {
    const callback = await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.on('request', (req, res) => {
        const url = new URL(req.url, redirectUri)
        if (req.method !== 'GET' || url.pathname !== '/callback') {
          res.writeHead(404).end()
          return
        }
        if (url.searchParams.get('state') !== request.state) {
          res.writeHead(400).end('Invalid state')
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('已收到回调，请返回终端查看登录结果。')
        resolve(url)
      })
      server.listen(43831, '127.0.0.1', () => console.log('请在浏览器打开', request.url))
    })
    return await auth.exchangeCode(callback, request)
  } finally {
    server.close()
  }
}
