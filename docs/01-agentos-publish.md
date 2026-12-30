# PublishKit 静态站点发布协议与打包约定

本文说明 AgentOS SaaS SDK 中 `PublishKitClient.publish()` 使用的协议。调用方负责取得 AgentOS 用户令牌并传入客户端。各 Kit 的实现状态、首次接入示例和本地运行步骤见 [中文 README](../README.zh-CN.md)。

仅托管时，SDK 发布后原网址直接可访问。将同一网页上架时，使用同一用户令牌、`appId` 和本次 `deploymentId` 调用 `submitForReview()`。从首次成功提交审核起，后续上传只保存文件。审核通过后，原网址才切换到该提交绑定的部署。撤审或驳回会保留已有线上内容。

## HTTP 协议

[`PublishKitClient`](../src/publish-kit/index.ts) 向服务基址下的 `POST /publishkit/static-deployments` 发起请求。请求头携带用户的 `Authorization: Bearer <accessToken>` 和本次发布的 `Idempotency-Key`。表单使用 `multipart/form-data`。

| 表单字段 | 编码约定 |
| --- | --- |
| `kind` | 当前支持 `static-site`。 |
| `requestKey` | 使用调用方传入的 `idempotencyKey`，与请求头 `Idempotency-Key` 一致。省略时 SDK 生成 UUID。支持 1 至 128 个英文字母、数字、下划线或连字符。 |
| `name` | 应用显示名称。同一发布重试时保持一致。 |
| `appId` | 首次创建时省略该字段；更新时传入服务返回的十进制正整数字符串，最大为有符号 64 位整数。调用方应始终以字符串保存。 |
| `archive` | 文件名为 `site.zip` 的二进制附件，包含快照目录下的文件。 |

服务端负责校验用户和 OAuth 客户端归属、检查归档内容、登记部署并分配访问地址。发布响应中的 `appId` 标识应用，`deploymentId` 标识本次上传，`url` 是固定网址。`status`、`liveDeploymentId` 和 `message` 与查询接口含义相同。

发布请求的超时时间为 120 秒。超时后，调用方可使用原幂等键重放原请求，由服务端识别已完成的部署。

`publish()`、`list()` 和 `get()` 收到 HTTP 错误响应时，统一抛出从 `agentos-plus-sdk-ts/publish` 导出的 `AgentOSApiError`。调用方可以根据 `status` 区分更新目标不存在或归属不匹配（404）、同一幂等键对应不同发布内容（409）等情况。`code` 携带服务端错误标识，缺省时使用 HTTP 状态码。`publish()` 的错误消息保留 HTTP 状态码和响应正文。用法见 [中文 README](../README.zh-CN.md#类型与错误处理)。

## 商店审核

- `uploadReviewAsset(appId, type, file, filename)` 通过 `POST /publishkit/published-apps/{appId}/assets` 上传 ICON 或 SCREENSHOT，返回可用于提审的素材键。
- `submitForReview(input)` 通过 `POST /publishkit/published-apps/{appId}/submissions` 提交 WEB 版本。提供版本号、支持语言、应用名称、分类、简要描述、图标和截图。已发布版本的更新需填写 `releaseNotes`。同一资料重试应复用素材键和幂等键，默认幂等键由部署 ID 和版本号组成。
- `getReview(appId, versionId)` 通过 `GET /publishkit/published-apps/{appId}/submissions/{versionId}` 查询当前审核状态。审核结果和网页托管状态分别通过 `reviewStatus` 和 `get(appId).status` 提供。

## 查询成品

`list()` 调用 `GET /publishkit/published-apps`，返回当前用户在当前 OAuth client 下的静态站点数组，按应用最近更新时间倒序。没有成品时返回空数组。`get(appId)` 调用 `GET /publishkit/published-apps/{appId}`，找不到、已删除或不属于当前用户和 client 时返回 404。两者均携带用户 Bearer token。Plus 从当前身份派生 Store OpenID 和 clientId，并以服务端凭据访问 Store 查询接口。

每项返回 `appId`、`name`、最近上传的 `deploymentId`、`url` 和 `status`。尚未分配域名时 `url` 为 null。`PUBLISHED` 表示网站正在提供 `liveDeploymentId` 对应的内容，有候选部署时它可与最近上传的版本不同。`STAGED` 表示尚未上线。`SUSPENDED` 表示后台已下架，允许保存新版本，`message` 提示联系管理员恢复。后两种状态的 `liveDeploymentId` 均为 null。

## 为什么要验证 ZIP 字节

SDK 每次调用都会重新读取目录并打包。即使文件内容相同，条目顺序或时间字段变化也会改变 ZIP 字节，影响按内容识别重试的服务。打包实现按相对路径排序，并将 ZIP 条目的日历字段固定为 `2000-01-01 00:00:00`。fflate 使用本地日期字段写入 ZIP，修改时间设置时需要保留跨时区字节一致性。

文件类型允许列表、路径校验与大小限制集中在[打包实现](../src/publish-kit/static-site.ts)。[归档测试](../tests/static-site.test.mjs)在临时目录生成多文件快照，并在不同时区的 Node.js 进程中比较完整 ZIP。调整压缩选项或升级 fflate 时，可用这条测试检查同一版本在不同主机上的重试行为；不同 SDK 版本之间的归档兼容性需要另行比较。

## 部署与验证

第三方应用使用自己注册的 OAuth 客户端获取 AgentOS 用户令牌，发布时需要 `agentos.write` 权限。Plus 负责将用户身份映射到 Store，PublishKit 只返回发布结果，不签发 Store 访问令牌。

自托管的 Plus 和 Store 需要使用同一身份体系，并配置好内置商店客户端和回调。独立 `external` 模式仅支持 `PUBLISH_OAUTH_CLIENT_ID` 指定的客户端。

本仓的 [HTTP 测试](../test/publish.test.mjs)用本地服务检查请求头、表单、更新和错误传播。[公开入口测试](../test/public-api.test.mjs)从包名导入 SDK，验证可见导出和调用行为。实际的 OAuth 鉴权、服务端幂等去重、网站上线与域名解析，需要在对应服务的集成环境验证。协议字段发生变化时，应核对 publishKit 的接收端和消费方的请求构造。
