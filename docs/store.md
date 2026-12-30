# 商店提交（Store Submission）接入指南

本文面向**宿主应用**（Vitul / Electron / 自建 Node 服务 / CI）开发者，说明如何接入 `agentos-plus-sdk-ts` 的商店模块，在应用内完成打包、上传与提交审核。

商店客户端与静态站点发布共用 AgentOS 用户令牌，请求 `{baseUrl}/publishkit/...`。

---

## 1. 你能得到什么

| 能力 | SDK 入口 |
|------|----------|
| 开发者资料查询与设置 | `storeClient.developer` |
| 应用创建与定位 | `storeClient.apps` |
| 本地打包（macOS / Windows zip、AgentOS `.agt`） | `storeClient.package`、`storeClient.submission.packageOnly` |
| 素材与安装包上传（分片、校验轮询） | `storeClient.upload` |
| 预检 + 编排提交（含提交前确认） | `storeClient.submission.submit` |
| WEB OAuth 配置 | `storeClient.webOAuth` |
| 命令行（登录、打包等） | `agentos-store`（`agentos-publish` 为别名） |

**运行环境**：Node.js **≥ 20**，**ESM**。令牌、打包、上传均在 **Node 进程**中执行，不要放在 WebView 内。

**默认 AgentOS 地址**（生产）：`https://www.agent-os.net/agentos-server`

商店模块不保存令牌，也不打开商店授权页、设置页或 AgentOS 关联页。宿主通过 AuthKit 登录，或直接传入已有用户令牌。

---

## 2. 安装

```bash
pnpm add agentos-plus-sdk-ts
# 或 npm install agentos-plus-sdk-ts
```

构建本仓库产物：

```bash
pnpm install --frozen-lockfile && pnpm build
```

TypeScript 从商店子路径导入：

```ts
import { StoreClient, /* 类型与工具按需 */ } from 'agentos-plus-sdk-ts/publish/store'
```

---

## 3. 架构要点（接入前必读）

```text
宿主 UI / CLI
  └─ AuthKitClient     → AgentOS /oauth2/*
  └─ StoreClient       → AgentOS /publishkit/...
                              └─ Plus 转发控制请求
                                   └─ Store /api/internal/store/...
  └─ 文件分片           → OSS 预签名 PUT
```

1. `StoreClient` 与 `PublishKitClient` 使用同一套 `baseUrl` 和 AgentOS 用户令牌。
2. 宿主保存令牌，并以字符串或函数传给 SDK。每次请求都会读取当前令牌。
3. 令牌刷新使用 `AuthKitClient.refreshToken()`，登出使用 `AuthKitClient.logout()`。
4. `StoreClient` 收到 401 时抛出 `AuthError`（`category` 为 `reauth_required`）。响应体为空或无法解析时，`message` 为「未登录或登录已失效，请刷新令牌或重新登录」。由宿主刷新令牌或重新登录。
5. 资料不全时调用资料设置接口，不打开浏览器设置页。
6. Web 应用同步失败时返回 `AGENTOS_SYNC_FAILED`，不要求再次关联 AgentOS。
7. **打包平台限制**：macOS zip 仅在 **darwin** 上打；Windows zip 仅在 **win32** 上打。
8. **上传**：图标、截图和安装包走商店 OSS 预签名分片。创建会话、预签名、完成和校验请求经 Plus；文件分片由 SDK 直接 PUT 到 OSS。Store 使用 `STORAGE_PROVIDER=oss`，并设置 `ALIYUN_OSS_MULTIPART_CLIENT=presigned`。

---

## 4. 最小接入流程

### 4.1 初始化

```ts
import { AuthKitClient } from 'agentos-plus-sdk-ts/auth'
import { StoreClient } from 'agentos-plus-sdk-ts/publish/store'

const tokens = { access_token: process.env.AGENTOS_ACCESS_TOKEN! }

const storeClient = new StoreClient({
  baseUrl: process.env.AGENTOS_BASE_URL!, // 例如 https://www.agent-os.net/agentos-server
  accessToken: () => tokens.access_token,
})
```

设备码登录示例：

```ts
const auth = new AuthKitClient({
  baseUrl: process.env.AGENTOS_BASE_URL!,
  clientId: process.env.AGENTOS_CLIENT_ID!,
})
const device = await auth.requestDeviceCode()
// 打开 device.verification_uri_complete，等待用户授权
const issued = await auth.pollDeviceToken(device)
tokens.access_token = issued.access_token
```

收到 `reauth_required` 后，宿主刷新令牌并重试原请求。

### 4.2 开发者资料与应用

创建应用前需要已设置显示名称和 Bundle ID 前缀。

```ts
let me = await storeClient.developer.getMe()
if (!me.displayName) {
  me = await storeClient.developer.setDisplayName('LiteVar')
}
if (!me.bundleIdPrefix) {
  me = await storeClient.developer.setBundleIdPrefix('com.litevar')
}
me = await storeClient.developer.assertProfileComplete()

const bundleIdSuffix = 'myapp'
const bundleId = `${me.bundleIdPrefix}.${bundleIdSuffix}`

const { appId, created } = await storeClient.apps.ensureApp({
  bundleId,
  bundleIdSuffix,
  appName: '我的应用',
})
```

`assertProfileComplete()` 在资料不全时直接抛出 `DEVELOPER_PROFILE_INCOMPLETE`。

### 4.3 打包（可选）

上传已有 zip / `.agt` 时可跳过；否则：

```ts
const pkg = await storeClient.submission.packageOnly({
  platform: 'macos', // windows | agentos_arm64 | agentos_x64
  sourcePath: '/path/to/My.app',
  // agentos: agtManifest: { manifestVersion: 1, kind: 'application', ... }
}, {
  beforePackage: async () => {
    // 注入：flutter build / 签名 / 公证等（SDK 不保管证书）
  },
})
```

### 4.4 发布（预检 → 确认 → 上传 → 提交）

```ts
const result = await storeClient.submission.submit({
  appId,
  appName: '我的应用',
  bundleIdSuffix,
  bundleId,
  iconPath: './assets/icon.png',
  screenshotPaths: ['./shots/1.png'],
  // 未更换的商店素材可复用 objectKey，不再走 upload-session（与 Web 控制台一致）：
  // iconPath: storeObjectKeyRef(app.iconAssetKey),
  // screenshotPaths: ['store-object-key:1001/2002/shot.png', './shots/new.png'],
  preflight: {
    identity: {
      categoryId: 1,
      englishDescription: '…',
      chineseAlias: '…',
      chineseDescription: '…',
    },
    // submissions 可由 publish 从 platforms 自动合并；也可显式传入
  },
  platforms: [
    {
      platform: 'MAC',
      version: '1.0.0',
      supportedLanguages: 'English, 中文',
      releaseNotes: '首次发布',
      minSupportedOsVersion: '1.0.0',
      installerAssetType: 'MAC_INSTALLER',
      package: pkg,
    },
  ],
  beforeBuild: async () => { /* 同打包钩子 */ },
  onProgress: (msg) => console.log(msg),
  confirm: async (summaries) => {
    // FR-11：宿主必须实现确认 UI；返回 false 则中止提交
    return userConfirmed(summaries)
  },
})
// result.submission[] 含 platformVersionId、reviewStatus
```

**WEB 平台**示例：不传安装包，提供 `deployUrl`：

```ts
{
  platform: 'WEB',
  version: '1.0.0',
  supportedLanguages: 'English',
  deployUrl: 'https://example.com/my-app/',
}
```

---

## 5. `StoreClient` 模块一览

| 属性 | 职责 |
|------|------|
| `config` | `baseUrl` 与 `accessToken` |
| `developer` | `getMe`、`setDisplayName`、`setBundleIdPrefix`、`assertProfileComplete`、`listAgentOsVersions` |
| `apps` | `listApps`、`getApp`、`ensureApp`、分类列表、审核状态查询 / 撤销等（**不含**绕过本地预审的提交 API） |
| `webOAuth` | WEB 应用 OAuth 凭据配置 |
| `upload` | `uploadPath`（ICON / SCREENSHOT / 各平台 INSTALLER） |
| `package` | `packageArtifact` |
| `submission` | `submit`（**唯一**对外提交审核入口，内置本地预审）、`packageOnly` |

**提交审核**：请只使用 `storeClient.submission.submit()`。SDK **不对外**暴露 `POST /dev/apps/{id}/platform-versions` 的直连接口，避免跳过本地预审。**本地预审**仍可单独调用包导出的 `runPreflight`、`runPreflightForSubmission`、`collectPreflightIssues*` 等（见 §7）。

常用工具导出：`loadAgentStoreYaml`、`runPreflight`、`PreflightFailedError`、`StoreApiError` 等（见[商店导出](../src/publish-kit/store/index.ts)）。

**Web OAuth 配置**：首次配置使用 `storeClient.webOAuth.configure(appId, input)`，获取 Client ID 和 Client Secret。之后更新登录回调地址或退出登录通知地址，使用 `updateCallback`，现有 Client Secret 保持不变：

```ts
const result = await storeClient.webOAuth.updateCallback(appId, {
  callbackUrl: ['https://example.com/oauth/callback'],
  logoutNotifyUrl: 'https://example.com/oauth/logout-notify',
});
```

每次调用会替换整组地址。省略 `logoutNotifyUrl` 或传入空字符串会清除已有的退出登录通知地址。重置密钥使用 `storeClient.webOAuth.rotateSecret(appId)`。

---

## 6. 配置与环境变量

| 项 | 构造参数 | 环境变量 | 默认 |
|----|----------|----------|------|
| AgentOS 地址 | `baseUrl` | `AGENTOS_BASE_URL` | 必填；保留 `/agentos-server` 等网关前缀 |
| 用户令牌 | `accessToken` | `AGENTOS_ACCESS_TOKEN` | 必填；字符串或每次请求读取的函数 |
| OAuth client | — | `AGENTOS_CLIENT_ID` | AuthKit / CLI 登录时需要 |
| 显示名称 | — | `AGENTOS_STORE_DISPLAY_NAME` | CLI 资料不全时使用 |
| Bundle ID 前缀 | — | `AGENTOS_STORE_BUNDLE_ID_PREFIX` | CLI 资料不全时使用 |

`StoreClient` 不再接收 `appName`、`hostClientId`、`storeWebBase`、`storeApiBase`、环回端口和凭证目录。新旧配置同时传入时返回配置错误。

商店素材和安装包由 SDK 直传 OSS。Plus 沿用开源版默认上传上限。静态站点压缩包上限为 50 MB。安装包大小由商店侧限制。

---

## 7. 提交前预检（本地）

SDK 在上传前调用 `runPreflightForSubmission`，规则与需求文档第 6 节一致，主要包括：

- 应用名称 ≤ 30 字符；**每个平台**截图 1–5 张（复用的 `store-object-key:` 也计入，每张 ≤ 5MB）。平台项可带自己的 `screenshotPaths`；缺省时使用请求级 `screenshotPaths`（所有平台共用，此时每个平台各自校验是否 ≤ 5 张）。
- 首版须图标、分类、英文描述；支持语言必填；非首版须更新说明。
- **非首版不可变字段**（`runPreflightForSubmission` / `submit` 拉取商店详情后）：**应用名称**、**Bundle ID** 须与商店一致；分类、描述、链接、图标等资料可在发布流程中照常修改。单独 `runPreflight` 须自行在 `appState.publishedIdentity` 填入 `{ name, bundleId }` 快照才会启用该规则。
- **支持语言**与开发者控制台一致：仅 `English`、`中文`（可写别名 `Chinese` / `简体中文`）。逗号分隔；SDK 会规范化为 `English, 中文` 再提交 API。**不支持** ISO 简写（如 `en`、`zh`）。
- 版本号须大于该平台已锁定最高版本。比较时，前两段按整数比较，第三段按小数位从左到右比较，例如 `1.0.8` 大于 `1.0.76637`。
- macOS / Windows / AgentOS 须 `minSupportedOsVersion`。
- `.agt` 内 `bundleId`、 `architecture` 与槽位一致；zip 内须能找到 `.app` / `.exe`。

失败抛出 `PreflightFailedError` 或带 `code` 的 `StoreApiError`，`category` 多为 `validation_failed`。

可单独预检：

```ts
import {
  runPreflight,
  collectPreflightIssues,
  runPreflightForSubmission,
  collectPreflightIssuesForSubmission,
} from 'agentos-plus-sdk-ts/publish/store'

// 仅本地字段规则（不拉取商店已发布版本 / identity 状态）
await runPreflight(preflightInput)

// 与 publish() 提交前一致：合并应用详情与各平台版本状态后再预检
await runPreflightForSubmission(
  { apps: storeClient.apps, developer: storeClient.developer },
  preflightInput,
  appId,
)
```

---

## 8. 上传与进度

SDK **未集成阿里云 OSS SDK**，上传方式完全由创建上传会话返回的 `method` 决定，客户端只实现下列两种：

| `method` | SDK 行为 |
|----------|----------|
| `BACKEND_MULTIPART` | 将文件 multipart 经 Plus 直传商店后端（常见于 local 存储或小文件）。 |
| `ALIYUN_OSS_PRESIGNED_MULTIPART` | 按会话分片向 Plus 换取预签名 URL，用 Node 自带 **`fetch` PUT** 直传 OSS，再 `complete` 合并。PUT 不携带 AgentOS 令牌。 |
| `ALIYUN_OSS_STS_MULTIPART` | **不支持**；抛出 `MULTIPART_NOT_SUPPORTED`（`upload_failed`）。 |

因此对接**生产 OSS 大文件**时，商店须让 upload-session 走 **预签名分片**，而不是 STS + 客户端 OSS SDK。联调 local 时一般为 `BACKEND_MULTIPART`。

安装包在 `complete` 之后，SDK 会轮询 `validation` 直至 `PASSED` 再参与提交。`upload.uploadPath(assetType, filePath, { onProgress })` 的 `onProgress` 含 `phase: 'session' | 'upload' | 'complete' | 'validation'`（安装包校验阶段为 `validation`）。

AgentOS 商店提交时 **`platform` 使用 `LINUX`**（非 `AGENTOS`），`installerAssetType` 为 `LINUX_ARM64_INSTALLER` 或 `LINUX_X64_INSTALLER`。

---

## 9. 错误处理

所有 SDK 错误继承 `AgentStoreError`，包含 `message`、`category` 和可选 `code`。本链路不返回商店页面地址，也不打开浏览器恢复。

**宿主职责**

1. 捕获 `AuthError` 后刷新令牌或重新登录，再重试原接口。
2. 捕获 `DEVELOPER_PROFILE_INCOMPLETE` 后调用资料设置接口，再重试原接口。
3. 捕获 `AGENTOS_SYNC_FAILED` 后处理失败原因并重试。

```ts
import { AgentStoreError } from 'agentos-plus-sdk-ts/publish/store'

async function listApps() {
  try {
    return await storeClient.apps.listApps()
  } catch (err) {
    if (!(err instanceof AgentStoreError)) throw err
    if (err.category === 'reauth_required') {
      // 宿主刷新令牌后重试
    }
    if (err.category === 'profile_incomplete') {
      await storeClient.developer.setDisplayName('LiteVar')
      await storeClient.developer.setBundleIdPrefix('com.litevar')
    }
    throw err
  }
}
```

### 9.1 `category` 与宿主建议

| category | 典型场景 | 宿主建议 |
|----------|----------|----------|
| `reauth_required` | 未登录、令牌过期或失效 | 刷新令牌或重新登录后**重试**原接口 |
| `profile_incomplete` | 资料未设置 | 调用 `setDisplayName` / `setBundleIdPrefix` 后**再次调用**原接口 |
| `agentos_sync_failed` | Web 应用同步失败 | 处理失败原因后重试 |
| `validation_failed` | 预检或字段校验 | 展示 `message` / issues |
| `version_conflict` | 版本过低或已占用 | 提示 bump 版本 |
| `upload_failed` | 上传会话、截图超限等 | 重试或重新上传 |
| `package_failed` | 跨平台打包、manifest 缺失 | 修正环境或产物 |

`StoreApiError` 另含 HTTP `status`。Plus 业务失败响应为 `{ error, code }`；鉴权失败发生在控制器之前时，沿用 Plus 现有 `R` 响应的 `msg` 和 `code`。若 401 响应体为空，SDK 仍返回 `AuthError`，并使用默认登录失效提示。

---

## 10. CLI `agentos-store`

在已安装 `agentos-plus-sdk-ts` 的项目中运行：

```bash
export AGENTOS_BASE_URL=https://www.agent-os.net/agentos-server
export AGENTOS_CLIENT_ID=cli
pnpm exec agentos-store login              # AgentOS 设备码登录
pnpm exec agentos-store whoami             # JSON
pnpm exec agentos-store package --platform macos --source ./My.app
pnpm exec agentos-store publish --config agentstore.yaml  # 加载配置并检查开发者资料
pnpm exec agentos-store logout             # 登出并清除本地令牌
```

CI 可直接设置 `AGENTOS_ACCESS_TOKEN`。CLI 将 AgentOS 令牌存入系统钥匙串，服务名为 `com.agentstore.agentos-plus-store`。`package` 为纯本地打包，不要求登录。

`pnpm exec agentos-publish` 可调用同一 CLI。配置文件见 [agentstore.yaml.example](../examples/agentstore.yaml.example)。

`agentstore.yaml` 为 P1 轻量子集解析（`loadAgentStoreYaml`）。`publish` 加载配置并检查开发者资料，资料不全时提示补充或读取对应环境变量，随后输出配置和 Bundle ID。该命令不会打包、上传或提交审核。需要打包时先调用 `storeClient.submission.packageOnly()`，再将安装包传给 `storeClient.submission.submit()` 上传并提审。

---

## 11. Vitul / OpenTool 宿主建议

1. 在 **Node 侧**依赖商店模块；前端通过既有 `callOpenTool` / `streamCallOpenTool` 调用。
2. OpenTool 后端将 **`store.*`** 方法转发到本机 Node SDK，负责登录 UI、发布确认、进度展示。
3. **`store.*` 仅给界面用**，不建议写入 `*-tools.json`，避免 agent 直接调发布能力。
4. 参考实现：`examples/desktop-demo/`（Electron；渲染进程通过 `window.storeClientDemo` 调用主进程 `storeClient:*` IPC，对应本机 `StoreClient` 实例）。

---

## 12. 审核状态（提交后需自行轮询）

`StoreSubmission.submit()` **只负责提交审核**，返回的 `submission[]` 里带有当时的 `platformVersionId`、`reviewStatus`（一般为待审核），**不会**在提交后继续轮询审核结果。

SDK **内置轮询**仅用于安装包上传后的 **OSS/服务端校验**（`upload` → `validation`），与管理员审核无关。

接入方若要「等到通过 / 驳回」，需自己实现轮询或 Webhook（若商店提供）：

| 方式 | SDK / API |
|------|-----------|
| 批量查状态（推荐） | `storeClient.apps.batchPlatformVersionReviewStatus([platformVersionId, …])`（`number \| string` 数组，单次最多 100） |
| 读应用详情 | `storeClient.apps.getApp(appId)` 中各平台版本的 `reviewStatus` |

示例逻辑（非 SDK 导出）：`examples/desktop-demo/electron/review-poll.ts`（间隔、可选超时、终态 `PUBLISHED` / `REJECTED` / `INVALIDATED`）。默认可一直轮询直至终态或手动取消。可复制到宿主工程或按同样契约自写。多个平台同时待审核时，把所有 `platformVersionId` 放进同一次批量查询即可。

撤销审核：

| 方式 | SDK / API |
|------|-----------|
| 撤销单个平台（推荐） | `storeClient.apps.cancelPlatformReview(appId, platform)`（`platform` 为 `MAC` / `WINDOWS` / `LINUX` / `WEB`） |
| 撤销该应用所有待审核平台 | `storeClient.apps.cancelReview(appId)` |

---

## 13. 示例与进一步阅读

| 资源 | 说明 |
|------|------|
| [README](../README.md) / [中文 README](../README.zh-CN.md) | 本地开发与桌面示例 |
| [examples/desktop-demo](../examples/desktop-demo/) | AgentOS 登录 + 多平台发布 UI |
| [AGENTS.md](../AGENTS.md) | 修改 SDK 时的约定 |

---

## 14. 当前限制（接入预期）

- **OSS**：仅支持 `BACKEND_MULTIPART` 与 `ALIYUN_OSS_PRESIGNED_MULTIPART`；商店若下发 `ALIYUN_OSS_STS_MULTIPART` 会直接失败。
- CLI `publish` 子命令尚未封装完整 `submission.submit()` 流水线，生产提审以 **SDK API** 为准。
- WEB 平台静态站部署使用同仓的 `agentos-plus-sdk-ts/publish`，与商店模块共用 AgentOS 用户令牌。
