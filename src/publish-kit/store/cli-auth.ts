import { Entry } from "@napi-rs/keyring";

const KEYCHAIN_SERVICE = "com.agentstore.agentos-plus-store";

export type AgentOsTokenSet = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
};

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function cliBaseUrl(): string {
  const value = process.env.AGENTOS_BASE_URL?.trim();
  if (!value) {
    throw new Error("请设置 AGENTOS_BASE_URL");
  }
  return trimSlash(value);
}

export function cliClientId(): string {
  const value = process.env.AGENTOS_CLIENT_ID?.trim();
  if (!value) {
    throw new Error("请设置 AGENTOS_CLIENT_ID");
  }
  return value;
}

function keychainAccount(baseUrl: string, clientId: string): string {
  return `${baseUrl}|${clientId}`;
}

export function loadCliTokens(baseUrl: string, clientId: string): AgentOsTokenSet | null {
  const envToken = process.env.AGENTOS_ACCESS_TOKEN?.trim();
  if (envToken) {
    return {
      access_token: envToken,
      refresh_token: "",
      token_type: "Bearer",
      expires_in: 0,
    };
  }
  try {
    const raw = new Entry(KEYCHAIN_SERVICE, keychainAccount(baseUrl, clientId)).getPassword();
    return raw ? JSON.parse(raw) as AgentOsTokenSet : null;
  } catch {
    return null;
  }
}

export function saveCliTokens(baseUrl: string, clientId: string, tokens: AgentOsTokenSet): void {
  new Entry(KEYCHAIN_SERVICE, keychainAccount(baseUrl, clientId)).setPassword(JSON.stringify(tokens));
}

export function clearCliTokens(baseUrl: string, clientId: string): void {
  try {
    new Entry(KEYCHAIN_SERVICE, keychainAccount(baseUrl, clientId)).deletePassword();
  } catch {
    // ignore missing keychain entries
  }
}

async function form(baseUrl: string, path: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(fields),
    redirect: "error",
  });
  const data = await res.json() as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error_description === "string" ? data.error_description : `HTTP ${res.status}`);
  }
  return data;
}

export async function loginWithDeviceCode(): Promise<AgentOsTokenSet> {
  const baseUrl = cliBaseUrl();
  const clientId = cliClientId();
  const started = await form(baseUrl, "/oauth2/device_authorization", {
    client_id: clientId,
    scope: "agentos.read agentos.write",
  });
  const deviceCode = String(started.device_code ?? "");
  const verify = String(started.verification_uri_complete ?? started.verification_uri ?? "");
  if (!deviceCode || !verify) {
    throw new Error("设备码授权响应无效");
  }
  console.error(`请在浏览器打开并完成授权: ${verify}`);
  const intervalMs = (typeof started.interval === "number" ? started.interval : 5) * 1000;
  const expiresAt = Date.now() + (typeof started.expires_in === "number" ? started.expires_in : 600) * 1000;
  while (Date.now() < expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    try {
      const token = await form(baseUrl, "/oauth2/token", {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: clientId,
      });
      if (typeof token.access_token !== "string" || typeof token.refresh_token !== "string") {
        throw new Error("令牌响应无效");
      }
      const tokens: AgentOsTokenSet = {
        access_token: token.access_token,
        refresh_token: token.refresh_token,
        token_type: typeof token.token_type === "string" ? token.token_type : "Bearer",
        expires_in: typeof token.expires_in === "number" ? token.expires_in : 3600,
      };
      saveCliTokens(baseUrl, clientId, tokens);
      return tokens;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes("authorization_pending") && !message.includes("slow_down")) {
        throw err;
      }
    }
  }
  throw new Error("设备码授权超时");
}

export async function refreshCliTokens(tokens: AgentOsTokenSet): Promise<AgentOsTokenSet> {
  if (!tokens.refresh_token) {
    return tokens;
  }
  const token = await form(cliBaseUrl(), "/oauth2/token", {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: cliClientId(),
  });
  if (typeof token.access_token !== "string" || typeof token.refresh_token !== "string") {
    throw new Error("刷新令牌失败");
  }
  const next: AgentOsTokenSet = {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    token_type: typeof token.token_type === "string" ? token.token_type : "Bearer",
    expires_in: typeof token.expires_in === "number" ? token.expires_in : 3600,
  };
  saveCliTokens(cliBaseUrl(), cliClientId(), next);
  return next;
}

export async function logoutCli(tokens: AgentOsTokenSet | null): Promise<void> {
  const baseUrl = cliBaseUrl();
  if (tokens?.access_token) {
    await fetch(`${baseUrl}/api/v1/auth/logout`, {
      headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: "application/json" },
      redirect: "error",
    }).catch(() => undefined);
  }
  if (!process.env.AGENTOS_ACCESS_TOKEN) {
    clearCliTokens(baseUrl, cliClientId());
  }
}
