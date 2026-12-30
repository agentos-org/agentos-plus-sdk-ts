#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { StoreClient } from "./client.js";
import { loadAgentStoreYaml } from "./config-file/agentstore-yaml.js";
import { StoreApiError } from "./errors/index.js";
import {
  cliBaseUrl,
  cliClientId,
  loadCliTokens,
  loginWithDeviceCode,
  logoutCli,
} from "./cli-auth.js";

function jsonOut(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function usage(): void {
  console.log(`agentos-store — Agent Store 开发者工具 CLI

用法:
  agentos-store login                AgentOS 设备码登录
  agentos-store logout               登出并清除本地令牌
  agentos-store whoami               当前开发者资料（JSON）
  agentos-store package --platform <macos|windows> --source <path>
  agentos-store publish --config <agentstore.yaml>  加载配置并检查资料，不提交审核

环境变量:
  AGENTOS_BASE_URL       AgentOS 地址，含 /agentos-server
  AGENTOS_CLIENT_ID      OAuth clientId
  AGENTOS_ACCESS_TOKEN   可选，CI 直接传入用户令牌
`);
}

function currentAccessToken(): string {
  const tokens = loadCliTokens(cliBaseUrl(), process.env.AGENTOS_CLIENT_ID?.trim() || "cli");
  if (!tokens?.access_token) {
    throw new Error("尚未登录，请先执行 agentos-store login 或设置 AGENTOS_ACCESS_TOKEN");
  }
  return tokens.access_token;
}

function createClient(): StoreClient {
  return new StoreClient({
    baseUrl: cliBaseUrl(),
    accessToken: () => currentAccessToken(),
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "help";

  try {
    switch (cmd) {
      case "login": {
        const tokens = await loginWithDeviceCode();
        jsonOut({ ok: true, token_type: tokens.token_type, expires_in: tokens.expires_in });
        break;
      }
      case "logout": {
        const tokens = loadCliTokens(cliBaseUrl(), process.env.AGENTOS_CLIENT_ID?.trim() || cliClientId());
        await logoutCli(tokens);
        jsonOut({ ok: true });
        break;
      }
      case "whoami": {
        const storeClient = createClient();
        try {
          jsonOut(await storeClient.developer.getMe());
        } finally {
          storeClient.dispose();
        }
        break;
      }
      case "package": {
        const platformIdx = args.indexOf("--platform");
        const sourceIdx = args.indexOf("--source");
        const platform = args[platformIdx + 1];
        const source = args[sourceIdx + 1];
        if (!platform || !source) {
          throw new Error("需要 --platform 与 --source");
        }
        const { PackageClient } = await import("./package/index.js");
        const result = await new PackageClient().packageArtifact({
          platform: platform as "macos" | "windows" | "agentos_arm64" | "agentos_x64",
          sourcePath: source,
        });
        jsonOut(result);
        break;
      }
      case "publish": {
        const storeClient = createClient();
        try {
          const configIdx = args.indexOf("--config");
          const configPath = configIdx >= 0 ? args[configIdx + 1] : "agentstore.yaml";
          const yaml = await loadAgentStoreYaml(configPath);
          if (!yaml.appName || !yaml.bundleIdSuffix) {
            throw new Error("agentstore.yaml 缺少 appName / bundleIdSuffix");
          }
          let me = await storeClient.developer.getMe();
          if (!me.displayName) {
            const displayName = process.env.AGENTOS_STORE_DISPLAY_NAME?.trim()
              || await promptProfile("显示名称: ");
            me = await storeClient.developer.setDisplayName(displayName);
          }
          if (!me.bundleIdPrefix) {
            const prefix = process.env.AGENTOS_STORE_BUNDLE_ID_PREFIX?.trim()
              || await promptProfile("Bundle ID 前缀: ");
            me = await storeClient.developer.setBundleIdPrefix(prefix);
          }
          me = await storeClient.developer.assertProfileComplete();
          const bundleId = `${me.bundleIdPrefix}.${yaml.bundleIdSuffix}`;
          jsonOut({
            message: "配置文件已加载；完整提交流程请通过 SDK API store.submission.submit() 编排产物与确认回调",
            bundleId,
            yaml,
          });
        } finally {
          storeClient.dispose();
        }
        break;
      }
      case "help":
      default:
        usage();
    }
  } catch (err) {
    if (err instanceof StoreApiError) {
      console.error(JSON.stringify({ error: err.message, code: err.code, status: err.status }));
    } else if (err instanceof Error) {
      console.error(JSON.stringify({ error: err.message }));
    } else {
      console.error(JSON.stringify({ error: String(err) }));
    }
    process.exitCode = 1;
  }
}

async function promptProfile(label: string): Promise<string> {
  if (!stdin.isTTY) {
    throw new Error("开发者资料不完整，请设置 AGENTOS_STORE_DISPLAY_NAME 和 AGENTOS_STORE_BUNDLE_ID_PREFIX");
  }
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const value = (await rl.question(label)).trim();
    if (!value) {
      throw new Error("资料不能为空");
    }
    return value;
  } finally {
    rl.close();
  }
}

await main();
