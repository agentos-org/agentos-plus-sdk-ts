# agentos-plus-sdk-ts

English · [简体中文](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/README.zh-CN.md) · [GitHub](https://github.com/agentos-org/agentos-plus-sdk-ts) · [Issues](https://github.com/agentos-org/agentos-plus-sdk-ts/issues) · [MIT](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/LICENSE)

A TypeScript SDK for AgentOS SaaS. Use it to sign in, deploy a static site, submit apps for Store review or check account usage from Node.js 20+ with ES modules.

## Installation

```sh
npm install agentos-plus-sdk-ts
```

Import a Kit by its subpath to load it independently. With a user access token, you can publish a site or query your balance directly.

| Import path | Client | Available operations |
| --- | --- | --- |
| `agentos-plus-sdk-ts/publish` | `PublishKitClient` | Deploy static sites and submit them for Store review |
| `agentos-plus-sdk-ts/publish/store` | `StoreClient` | Agent Store packaging, upload and multi-platform review |
| `agentos-plus-sdk-ts/auth` | `AuthKitClient` | Browser or device login, token refresh, user info and logout |
| `agentos-plus-sdk-ts/usage` | `UsageKitClient` | Query subscriptions, quota, balance, spending and savings |
| `agentos-plus-sdk-ts/remote` | `RemoteKitClient` | Placeholder for SaaS remote forwarding |

To share configuration across Kits, import `AgentOSPlus` from `agentos-plus-sdk-ts`. Its `authKit`, `publishKit`, `usageKit` and `remoteKit` properties each create one client on first access and reuse it. The root entry imports all four modules. Use the subpaths above for independent module loading.

## Publish a static site

Set `AGENTOS_BASE_URL` to your SaaS service base URL, including any gateway prefix. Set `AGENTOS_ACCESS_TOKEN` to a user token with `agentos.write`. Point `directory` at the built site containing `index.html`. PublishKit takes the token directly and requires no OAuth `clientId`.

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

Save the returned `appId` as a string. Pass it to `publish()` to update the same site. Reuse the idempotency key when retrying the same snapshot and choose a new key for each new version.

The SDK uploads to `/publishkit/static-deployments` and sends `idempotencyKey` as the `requestKey` form field. Site queries use `/publishkit/published-apps` under the same service base URL.

Use `list()` for sites owned by the current user and OAuth client, or `get(appId)` for one site. Publish, get and list report the current site status. `PUBLISHED` means the URL serves `liveDeploymentId`. `STAGED` means it has no live release. `SUSPENDED` means uploads are saved while the site stays offline. Show the returned `message` and ask the user to contact an administrator. Restoring hosting serves the most recent deployment eligible to go live. Queries require deployments of Plus and Store that include the published-app endpoints. The `agentos-plus-sdk-ts/static-site` import remains available. [Publishing protocol and archive rules (Chinese)](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/docs/01-agentos-publish.md)

### Submit the hosted site to the Store

Before the first submission, `publish()` updates the URL immediately. Hosting alone does not list the site. After submission, further uploads are staged. Approval switches the same URL to the reviewed deployment. Compare `liveDeploymentId === deploymentId` to check whether an upload is live. Upload review assets with the same Plus token or reuse asset keys for this app.

```ts
import { readFile } from 'node:fs/promises'

const icon = await publish.uploadReviewAsset(site.appId, 'ICON', new Blob([await readFile('icon.png')], { type: 'image/png' }), 'icon.png')
const screenshot = await publish.uploadReviewAsset(site.appId, 'SCREENSHOT', new Blob([await readFile('screen.png')], { type: 'image/png' }), 'screen.png')
const submission = await publish.submitForReview({
  appId: site.appId, deploymentId: site.deploymentId, version: '1.0.0',
  supportedLanguages: ['English'], name: 'My site', shortDescription: 'A guide to local gardens',
  categoryId: process.env.STORE_CATEGORY_ID!, iconAssetKey: icon, screenshotAssetKeys: [screenshot],
})
console.log(await publish.getReview(site.appId, submission.versionId))
```

Supply `releaseNotes` when updating an approved listing. Retry with the same asset keys. The default idempotency key is derived from the deployment ID and version.

## Submit an app to Agent Store

The SDK includes the Store client and both CLI commands.

```sh
npm install agentos-plus-sdk-ts
```

The Store client shares `baseUrl` and the AgentOS user token with `PublishKitClient` and sends Store requests to `{baseUrl}/publishkit/...`. Pass app metadata, icon, screenshots and a `platforms` array. For macOS (`MAC`) and Windows (`WINDOWS`), supply installer ZIPs. For AgentOS (`LINUX`), supply an arm64 or x64 `.agt` package, or both. A Web item (`WEB`) takes an existing `deployUrl`. The submission result includes a `platformVersionId` and `reviewStatus` for each platform.

```ts
import { StoreClient, type StoreSubmissionRequest } from 'agentos-plus-sdk-ts/publish/store'

async function submitForReview(input: Omit<StoreSubmissionRequest, 'appId' | 'bundleId'>) {
  const store = new StoreClient({
    baseUrl: process.env.AGENTOS_BASE_URL!,
    accessToken: process.env.AGENTOS_ACCESS_TOKEN!,
  })
  try {
    let developer = await store.developer.getMe()
    if (!developer.displayName) {
      developer = await store.developer.setDisplayName('LiteVar')
    }
    if (!developer.bundleIdPrefix) {
      developer = await store.developer.setBundleIdPrefix('com.litevar')
    }
    developer = await store.developer.assertProfileComplete()
    const bundleId = `${developer.bundleIdPrefix}.${input.bundleIdSuffix}`
    const { appId } = await store.apps.ensureApp({ ...input, bundleId })
    return await store.submission.submit({ ...input, bundleId, appId })
  } finally {
    store.dispose()
  }
}
```


From the repository root, run `pnpm demo:store` for the Electron example. Sign in with AgentOS, locate or create the Store app, select the platform and supply its installer or Web URL. The example covers preflight checks, upload, review status and cancellation. Hosts can also configure Web OAuth through `store.webOAuth`. The SDK provides the `agentos-store` CLI and its `agentos-publish` alias. [Desktop example](examples/desktop-demo/) · [Store integration guide (Chinese)](docs/store.md)

`agentos-store publish --config <path>` loads the configuration and checks the developer profile. It fills missing profile details from environment variables or prompts, then prints the configuration and Bundle ID. The command does not package, upload or submit an app for review. To submit an app, prepare any required installer with `store.submission.packageOnly()` and pass it to `store.submission.submit()`.

## Sign in with AuthKit

Use a registered OAuth `clientId` to start authorization, exchange a code or refresh tokens. For a CLI with Device Code enabled, display the verification URL and poll while the user signs in. `pollDeviceToken(device, signal?)` also accepts an `AbortSignal` for cancellation.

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

For browser login, call `getAuthorizationUrl({ redirectUri })`, save the returned request in the user’s server-side session, and redirect to `request.url`. In the callback, retrieve and remove that request, then call `exchangeCode(callbackUrl, request)`. AuthKit checks the state and exchanges the code with the original PKCE verifier. [Browser and device examples](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/auth.mjs)

Your application owns token storage. Pass `tokens.access_token` to another Kit or supply an `accessToken` function that returns the latest token, synchronously or asynchronously, on each request. Refresh once per session at a time with `refreshToken(tokens.refresh_token)` and replace the entire token set. An AuthKit client configured with an access token can call `getUserInfo()` and `logout()`. Logout revokes authorizations tied to the same login session.

## Query account usage

```ts
import { UsageKitClient } from 'agentos-plus-sdk-ts/usage'

const usage = new UsageKitClient({
  baseUrl: process.env.AGENTOS_BASE_URL!,
  accessToken: process.env.AGENTOS_ACCESS_TOKEN!,
})

const [quota, balance] = await Promise.all([usage.getQuota(), usage.getBalance()])
console.log(quota?.usage, balance.availableBalance)
```

| Methods | Result |
| --- | --- |
| `getSubscription()`, `getQuota()` | Current plan and quota by window, including remaining percentage and reset time. Both can return `null` when there is no current plan. |
| `getBalance()`, `listTransactions(query?)` | Posted, gift, pending and available balances, auto-renew status, and paginated transactions |
| `getUsageSummary()`, `listUsageRecords(query?)` | Spending today and over the last seven days, and paginated spending records |
| `getSavingsSummary()`, `listSavingsRecords(query?)` | Daily, weekly and monthly savings, and paginated savings records |

Amounts use the server’s unit of fen (0.01 yuan). Available balance, pending charges and spending totals retain their decimal-string precision. For paginated calls, `pageNum` starts at 1, `pageSize` is at most 100, and rows are in `contentData`. Use `startDate` and `endDate` for spending or savings, and `startTime` and `endTime` for transactions. All dates use `YYYY-MM-DD`. Transactions also accept `type`, `sourceType` and `paymentId`.

## Types and errors

The SaaS Kits include TypeScript declarations and export the same `AgentOSApiError` class. Projects with standard Web API types can use the declarations without installing `@types/node` for the SDK. Import the error class alongside the client to handle HTTP and business errors. `status` holds the HTTP status. `code` holds the service error code or falls back to the HTTP status. A business error can arrive with HTTP 200.

For user info, balance, summaries and paginated queries, missing, null or non-object `data` raises `AgentOSApiError` with `code` set to `INVALID_RESPONSE`. `getSubscription()` and `getQuota()` allow empty data. `logout()` resolves to `void`.

Store submissions expose `AgentStoreError`, `StoreApiError` and recovery actions through `/publish/store`.

## Run the demos from source

Use pnpm to install the workspace dependencies. The test command builds the SDK and checks the public types before running both the SaaS and Store tests.

```sh
git clone https://github.com/agentos-org/agentos-plus-sdk-ts.git
cd agentos-plus-sdk-ts
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

To use the local build in another project, run `pnpm add /absolute/path/to/agentos-plus-sdk-ts` in that project.

Export `AGENTOS_BASE_URL` in the terminal where you run each demo. Choose the demo for the operation you want.

| Demo | Credentials | Command and expected output |
| --- | --- | --- |
| [AuthKit](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/auth.mjs) | `AGENTOS_CLIENT_ID` registered for the selected flow | Run `pnpm demo:auth browser` or `pnpm demo:auth device`. Open the URL printed in the terminal and complete authorization. The demo prints the current user's name and subject. |
| [UsageKit](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/usage.mjs) | `AGENTOS_ACCESS_TOKEN` | `pnpm demo:usage summary` shows the plan, quota, balance, spending and savings. `pnpm demo:usage records 1 2026-12-01 2026-12-15` shows page 1 of spending, savings and transactions for that period. Choose dates with activity in your account. |
| [PublishKit](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/web-demo/publish.mjs) | `AGENTOS_ACCESS_TOKEN` with `agentos.write` | Follow the upload and query commands below. The first upload prints the site's `appId`, `deploymentId` and `url`. |

For browser login, register the exact callback `http://127.0.0.1:43831/callback`. Device login requires a client with Device Code enabled. To exercise refresh and server-side logout, run `pnpm demo:auth device --refresh --logout` with a test session. The login demo keeps its tokens in its own process. Supply a user token separately when running the standalone UsageKit or PublishKit demo.

For a local preview, run `pnpm web` and open `http://127.0.0.1:4173/` (default port). You can also publish the sample directory directly. For PublishKit only, you can copy [the environment template](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/web-demo/.env.example) to `examples/web-demo/.env`. `PUBLISH_API_URL` takes precedence over `AGENTOS_BASE_URL`.

```sh
PUBLISH_IDEMPOTENCY_KEY=demo-v1 pnpm demo:publish ./examples/web-demo/site
```

Copy the returned app ID into `APP_ID` below. The second upload updates the existing site. The last two commands print its details and the list of sites visible to this user and OAuth client.

```sh
APP_ID='123'  # Replace with the appId from the first upload
PUBLISH_IDEMPOTENCY_KEY=demo-v2 pnpm demo:publish ./examples/web-demo/site "$APP_ID"
pnpm demo:publish --get "$APP_ID"
pnpm demo:publish --list
```

The combined example uses an existing token or device login to query the user, quota, balance and published sites. Run it with `node examples/account.mjs` after building. [Account example](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/examples/account.mjs) · [Contributor guide](https://github.com/agentos-org/agentos-plus-sdk-ts/blob/main/AGENTS.md)
