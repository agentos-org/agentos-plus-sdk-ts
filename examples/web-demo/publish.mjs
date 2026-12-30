import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PublishKitClient } from "agentos-plus-sdk-ts/publish";

const pkgRoot = dirname(fileURLToPath(import.meta.url));
loadDotEnv(join(pkgRoot, ".env"));

const directory = process.argv[2];
const appIdArg = process.argv[3];

if (!directory) {
  console.log(`用法:
  cp .env.example .env   # 填 PUBLISH_API_URL、AGENTOS_ACCESS_TOKEN 等
  pnpm dev               # 本地预览 ./site
  pnpm publish:site      # 首次发布
  pnpm publish:site <app-id>   # 更新（或设置 PUBLISH_APP_ID）

查询: node publish.mjs --list 或 node publish.mjs --get <app-id>
也可: node publish.mjs <snapshot-directory> [app-id]`);
  process.exit(0);
}

const baseUrl = process.env.PUBLISH_API_URL?.trim() || process.env.AGENTOS_BASE_URL?.trim();
const accessToken = process.env.AGENTOS_ACCESS_TOKEN?.trim();
if (!baseUrl || !accessToken) {
  throw new Error("请设置 PUBLISH_API_URL 或 AGENTOS_BASE_URL，并提供 AGENTOS_ACCESS_TOKEN");
}

const client = new PublishKitClient({ baseUrl, accessToken });
if (directory === "--list") {
  console.table(await client.list());
} else if (directory === "--get") {
  if (!appIdArg) throw new Error("用法：--get <app-id>");
  console.log(await client.get(appIdArg));
} else {
  const appId = appIdArg?.trim() || process.env.PUBLISH_APP_ID?.trim() || undefined;
  const idempotencyKey = process.env.PUBLISH_IDEMPOTENCY_KEY?.trim();
  if (!idempotencyKey) throw new Error("请设置本次发布的 PUBLISH_IDEMPOTENCY_KEY");

  const result = await client.publish({
    kind: "static-site",
    appId,
    name: "SDK 示例网页",
    directory,
    idempotencyKey,
  });
  console.log(result);
  if (result.status === "PUBLISHED" && result.liveDeploymentId === result.deploymentId) {
    console.log("已上线的网址:", result.url);
  }
}

function loadDotEnv(filePath) {
  if (!existsSync(filePath)) {
    return;
  }
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}