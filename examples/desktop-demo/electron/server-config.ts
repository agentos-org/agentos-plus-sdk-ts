import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const DEMO_DEFAULT_AGENTOS_BASE_URL = "https://www.agent-os.net/agentos-server";
export const DEMO_DEFAULT_AGENTOS_CLIENT_ID = "desktop-demo";
export const DEMO_DEFAULT_AGENTOS_REDIRECT_URI = "http://127.0.0.1:43831/callback";

export type DemoServerConfig = {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
};

function trimSlash(url: string): string {
  return url.replace(/\/$/, "");
}

function normalizeRedirectUri(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("OAuth 回调地址须为合法 URL");
  }
  if (parsed.protocol !== "http:") {
    throw new Error("OAuth 回调地址须使用 http 本机回环地址");
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("OAuth 回调地址须为 127.0.0.1 或 localhost");
  }
  if (!parsed.port) {
    throw new Error("OAuth 回调地址须包含端口");
  }
  if (!parsed.pathname || parsed.pathname === "/") {
    throw new Error("OAuth 回调地址须包含回调路径");
  }
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString();
}

export function normalizeDemoServerConfig(input: DemoServerConfig): DemoServerConfig {
  const baseUrl = input.baseUrl?.trim();
  const clientId = input.clientId?.trim();
  const redirectUri = input.redirectUri?.trim();
  if (!baseUrl) {
    throw new Error("请填写 AgentOS 地址");
  }
  if (!clientId) {
    throw new Error("请填写 OAuth clientId");
  }
  if (!redirectUri) {
    throw new Error("请填写 OAuth 回调地址");
  }
  try {
    new URL(baseUrl);
  } catch {
    throw new Error("地址须为合法 URL");
  }
  return {
    baseUrl: trimSlash(baseUrl),
    clientId,
    redirectUri: normalizeRedirectUri(redirectUri),
  };
}

export function demoDefaultServerConfig(): DemoServerConfig {
  return {
    baseUrl: DEMO_DEFAULT_AGENTOS_BASE_URL,
    clientId: DEMO_DEFAULT_AGENTOS_CLIENT_ID,
    redirectUri: DEMO_DEFAULT_AGENTOS_REDIRECT_URI,
  };
}

export function serverConfigPath(appPath: string): string {
  return join(appPath, ".data", "server-config.json");
}

export function loadDemoServerConfig(appPath: string): DemoServerConfig {
  const path = serverConfigPath(appPath);
  if (!existsSync(path)) {
    return demoDefaultServerConfig();
  }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<DemoServerConfig> & {
      storeApiBase?: string;
      storeWebBase?: string;
    };
    return normalizeDemoServerConfig({
      baseUrl: raw.baseUrl ?? DEMO_DEFAULT_AGENTOS_BASE_URL,
      clientId: raw.clientId ?? DEMO_DEFAULT_AGENTOS_CLIENT_ID,
      redirectUri: raw.redirectUri ?? DEMO_DEFAULT_AGENTOS_REDIRECT_URI,
    });
  } catch {
    return demoDefaultServerConfig();
  }
}

export function saveDemoServerConfig(appPath: string, config: DemoServerConfig): void {
  const path = serverConfigPath(appPath);
  const normalized = normalizeDemoServerConfig(config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
}

export function tokenStorePath(appPath: string): string {
  return join(appPath, ".data", "agentos-tokens.json");
}
