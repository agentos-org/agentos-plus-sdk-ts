# agentos-plus-sdk-ts

[English](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/README.md) · 简体中文 · [GitHub](https://github.com/agentos-org/agentos-plus-sdk-ts) · [问题反馈](https://github.com/agentos-org/agentos-plus-sdk-ts/issues) · [MIT](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/LICENSE)

面向 AgentOS SaaS 的 TypeScript SDK，支持 Node.js 20+ 和 ES 模块，可用于登录、发布静态站点和查询账户用量。

## 安装

```sh
npm install agentos-plus-sdk-ts
```

每个 Kit 都可以通过独立子路径按需加载。已有用户令牌时，可以直接发布站点或查询余额。

| 导入路径 | 客户端 | 已提供的能力 |
| --- | --- | --- |
| `agentos-plus-sdk-ts/publish` | `PublishKitClient` | 发布、更新和查询静态站点 |
| `agentos-plus-sdk-ts/auth` | `AuthKitClient` | 浏览器或设备登录、令牌刷新、用户信息和登出 |
| `agentos-plus-sdk-ts/usage` | `UsageKitClient` | 查询订阅、额度、余额、消费和节省金额 |
| `agentos-plus-sdk-ts/remote` | `RemoteKitClient` | SaaS 远程转发占位 |

多个 Kit 共用配置时，可从 `agentos-plus-sdk-ts` 导入 `AgentOSPlus`。其 `authKit`、`publishKit`、`usageKit`、`remoteKit` 属性在首次访问时分别创建实例并复用。根入口会导入四个模块，按需加载单个模块时请使用上表的独立子路径。

## 发布静态站点

将 `AGENTOS_BASE_URL` 设置为 SaaS 服务基址，保留部署使用的网关前缀。`AGENTOS_ACCESS_TOKEN` 填写具有 `agentos.write` 权限的用户令牌。将 `directory` 指向含 `index.html` 的站点构建目录。PublishKit 直接使用传入的令牌，无需配置 OAuth `clientId`。

```ts
import { PublishKitClient } from 'agentos-plus-sdk-ts/publish'

const publish = new PublishKitClient({
  baseUrl: process.env.AGENTOS_BASE_URL!,
  accessToken: process.env.AGENTOS_ACCESS_TOKEN!,
})

const site = await publish.publish({
  kind: 'static-site',
  name: 'My site',
  directory: './dist',
  idempotencyKey: 'my-site-v1',
})

if (site.status === 'SUSPENDED') console.warn(site.message)
else console.log(site.appId, site.liveDeploymentId, site.url)
```

将返回的 `appId` 保存为字符串。更新同一站点时，把它传给 `publish()`。重试同一份快照时复用幂等键，发布新版本时换用新键。

`list()` 列出当前用户在当前 OAuth client 下的站点，`get(appId)` 查询单个站点。发布、详情和列表均返回站点当前状态。`PUBLISHED` 表示网址可访问，当前提供的版本为 `liveDeploymentId`。`STAGED` 表示尚无线上版本。`SUSPENDED` 表示后台已下架，新文件仍可保存。此时应展示返回的 `message`，提示用户联系管理员。管理员可恢复指定版本，因此线上版本可能与上传的 `deploymentId` 不同。查询需要部署包含成品查询接口的 Plus 和 Store。原有导入路径 `agentos-plus-sdk-ts/static-site` 也可使用。如需向 Agent Store 提审，可将发布结果的 URL 作为 `deployUrl` 传给独立的 `agent-store-publish` SDK。[发布协议与打包约定](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/docs/01-agentos-publish.md)

## 通过 AuthKit 登录

发起授权、用授权码换取令牌或刷新令牌时，使用已注册的 OAuth `clientId`。CLI 可使用启用了 Device Code 的客户端，显示验证地址并在用户登录期间轮询。`pollDeviceToken(device, signal?)` 可接收 `AbortSignal` 来取消等待。

```ts
import { AuthKitClient } from 'agentos-plus-sdk-ts/auth'

const auth = new AuthKitClient({
  baseUrl: process.env.AGENTOS_BASE_URL!,
  clientId: process.env.AGENTOS_CLIENT_ID!,
})

const device = await auth.requestDeviceCode()
console.log(device.verification_uri_complete)
const tokens = await auth.pollDeviceToken(device)
```

浏览器登录时，调用 `getAuthorizationUrl({ redirectUri })`，将返回的请求保存在当前用户的服务端会话中，再跳转到 `request.url`。处理回调时，从会话取出并移除原请求，再调用 `exchangeCode(callbackUrl, request)`。AuthKit 会校验 state 并使用原 PKCE verifier 换取令牌。[浏览器与设备登录示例](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/auth.mjs)

令牌由应用保存。可以把 `tokens.access_token` 传给其他 Kit，也可以给 `accessToken` 传入同步或异步函数，让客户端在每次请求时读取最新令牌。同一会话每次只发起一个 `refreshToken(tokens.refresh_token)` 请求，成功后替换整组令牌。配置了用户令牌的 AuthKit 可调用 `getUserInfo()` 和 `logout()`。服务端登出会撤销同一登录会话关联的授权。

## 查询用量和余额

```ts
import { UsageKitClient } from 'agentos-plus-sdk-ts/usage'

const usage = new UsageKitClient({
  baseUrl: process.env.AGENTOS_BASE_URL!,
  accessToken: process.env.AGENTOS_ACCESS_TOKEN!,
})

const [quota, balance] = await Promise.all([usage.getQuota(), usage.getBalance()])
console.log(quota?.usage, balance.availableBalance)
```

| 方法 | 返回内容 |
| --- | --- |
| `getSubscription()`、`getQuota()` | 当前套餐、各时间窗口的剩余额度百分比和重置时间。无当前套餐时，两者均可返回 `null`。 |
| `getBalance()`、`listTransactions(query?)` | 已入账、赠送、待结算及可用余额，自动续费状态，以及分页余额流水 |
| `getUsageSummary()`、`listUsageRecords(query?)` | 今日和近七日消费金额，以及分页消费明细 |
| `getSavingsSummary()`、`listSavingsRecords(query?)` | 本日、本周、本月节省金额，以及分页节省明细 |

金额单位为分。可用余额、待结算金额和消费汇总保留服务端的十进制字符串精度。分页从 `pageNum: 1` 开始，`pageSize` 最大为 100，记录在 `contentData` 中。消费和节省明细的日期参数为 `startDate`、`endDate`，余额流水使用 `startTime`、`endTime`，格式均为 `YYYY-MM-DD`。流水还可按 `type`、`sourceType` 和 `paymentId` 筛选。

## 类型与错误处理

所有入口都包含 TypeScript 声明，并导出同一个 `AgentOSApiError` 类。已包含标准 Web API 类型的项目可以直接使用这些声明，无需为 SDK 安装 `@types/node`。从当前 Kit 导入异常类即可处理 HTTP 和业务错误。`status` 是 HTTP 状态码，`code` 是服务端错误码，缺省时使用 HTTP 状态码。服务端也可能在 HTTP 200 响应中返回业务错误。

查询用户信息、余额、汇总或分页明细时，如果 `data` 缺失、为 `null` 或不是所需的对象，SDK 会抛出 `code` 为 `INVALID_RESPONSE` 的 `AgentOSApiError`。`getSubscription()` 和 `getQuota()` 允许空数据，`logout()` 成功时返回 `void`。

## 从源码运行示例

使用 pnpm 安装工作区依赖。`pnpm test` 会先构建 SDK 并检查公开类型，再运行测试。

```sh
git clone https://github.com/agentos-org/agentos-plus-sdk-ts.git
cd agentos-plus-sdk-ts
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

在其他项目中使用本地构建时，在调用方项目执行 `pnpm add /absolute/path/to/agentos-plus-sdk-ts`，将路径替换为本仓的实际位置。

在运行示例的终端导出 `AGENTOS_BASE_URL`，然后按要体验的功能选择示例。

| 示例 | 所需凭据 | 运行命令和预期结果 |
| --- | --- | --- |
| [AuthKit](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/auth.mjs) | 为相应授权方式注册的 `AGENTOS_CLIENT_ID` | 运行 `pnpm demo:auth browser` 或 `pnpm demo:auth device`。打开终端显示的地址并完成授权，终端会输出当前用户名和用户标识。 |
| [UsageKit](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/usage.mjs) | `AGENTOS_ACCESS_TOKEN` | `pnpm demo:usage summary` 显示套餐、额度、余额、消费和节省金额。`pnpm demo:usage records 1 2026-12-01 2026-12-15` 查询该日期范围内第一页消费明细、节省明细和余额流水，可替换为账号有记录的日期。 |
| [PublishKit](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/web-demo/publish.mjs) | 具有 `agentos.write` 权限的 `AGENTOS_ACCESS_TOKEN` | 按下方命令上传和查询。首次发布会输出站点的 `appId`、`deploymentId` 和 `url`。 |

浏览器模式需要登记完整回调地址 `http://127.0.0.1:43831/callback`。设备模式需要启用了 Device Code 的客户端。要体验刷新和服务端登出，可用测试会话运行 `pnpm demo:auth device --refresh --logout`。登录示例仅在自身进程内保存令牌。单独运行 UsageKit 或 PublishKit 示例时，需要另外提供用户令牌。

要先在本地预览，可运行 `pnpm web` 并打开 `http://127.0.0.1:4173/`（默认端口），也可以直接发布示例目录。PublishKit 示例还支持将[环境变量模板](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/web-demo/.env.example)复制为 `examples/web-demo/.env`，其中 `PUBLISH_API_URL` 优先于 `AGENTOS_BASE_URL`。

```sh
PUBLISH_IDEMPOTENCY_KEY=demo-v1 pnpm demo:publish ./examples/web-demo/site
```

把返回的应用 ID 填入下方的 `APP_ID`。第二次上传会更新已有站点。最后两条命令分别显示站点详情，以及当前用户和 OAuth client 可见的站点列表。

```sh
APP_ID='123'  # 替换为首次上传返回的 appId
PUBLISH_IDEMPOTENCY_KEY=demo-v2 pnpm demo:publish ./examples/web-demo/site "$APP_ID"
pnpm demo:publish --get "$APP_ID"
pnpm demo:publish --list
```

综合示例可使用已有令牌或设备登录，一次查询用户、额度、余额和静态站点。构建后运行 `node examples/account.mjs`。[账户示例](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/account.mjs) · [协作指南](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/AGENTS.md)
