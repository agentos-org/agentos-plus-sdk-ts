# agentos-plus-sdk-ts 协作指南

本仓维护 AgentOS SaaS 专用 SDK `agentos-plus-sdk-ts`。命令从仓库根目录执行，公开用法见 [README](README.md)。商店提交 SDK 位于 [src/publish-kit/store](src/publish-kit/store/)，通过 `/publish/store` 按需使用。

## 按变更定位代码和测试

| 变更 | 实现与验证 |
| --- | --- |
| 公开 API、类型或包入口 | [src/index.ts](src/index.ts)、[package.json](package.json) 的 `exports`、[test/public-api.test.mjs](test/public-api.test.mjs) |
| AuthKit、UsageKit 和 RemoteKit 占位 | [src/auth-kit/](src/auth-kit/)、[src/usage-kit/](src/usage-kit/)、[src/remote-kit/](src/remote-kit/)、[账号与查询测试](test/saas-kits.test.mjs)。实现业务方法时同步更新 [README](README.md) 和 [中文 README](README.zh-CN.md) 的 Kit 状态表。 |
| PublishKit 字段、鉴权或响应 | [src/publish-kit/](src/publish-kit/)、[test/publish.test.mjs](test/publish.test.mjs) |
| 静态站点归档 | [src/publish-kit/static-site.ts](src/publish-kit/static-site.ts)、[tests/static-site.test.mjs](tests/static-site.test.mjs) |
| 商店多平台提审 | [商店入口](src/publish-kit/store/index.ts)、[测试](test/store/)、[接入指南](docs/store.md)、[桌面示例](examples/desktop-demo/) |
| PublishKit 示例 | [examples/web-demo/](examples/web-demo/) |
| 独立子路径及兼容入口 `./static-site` | [package.json](package.json)、[独立加载测试](test/independent-kits.test.mjs)、[消费者类型检查](test/consumer/index.mts) |
| 公共 HTTP 异常与响应校验 | [src/core/http.ts](src/core/http.ts)、[test/saas-kits.test.mjs](test/saas-kits.test.mjs)、[test/publish.test.mjs](test/publish.test.mjs) |

## 验证

- `pnpm typecheck`、`pnpm test`（会先 `pnpm build`）
- `dist/` 由 TypeScript 生成，勿手改
