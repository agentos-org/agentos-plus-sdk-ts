export type AccessTokenProvider = string | (() => string | Promise<string>);

export type StoreClientOptions = {
  /** AgentOS 服务根路径，例如 https://www.agent-os.net/agentos-server */
  baseUrl: string;
  /** AgentOS 用户令牌，或每次请求读取当前令牌的函数 */
  accessToken: AccessTokenProvider;
};

export type StoreConfig = {
  baseUrl: string;
  accessToken: AccessTokenProvider;
};

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function hasLegacyStoreOptions(input: Record<string, unknown>): boolean {
  return [
    "appName",
    "hostClientId",
    "storeWebBase",
    "storeApiBase",
    "loopbackHost",
    "loopbackPort",
    "credentialDir",
    "autoRecovery",
  ].some((key) => key in input && input[key] !== undefined);
}

/** 校验统一发布配置；保留 `/agentos-server` 等网关前缀并去除末尾斜杠 */
export function createStoreConfig(input: StoreClientOptions): StoreConfig {
  if (!input || typeof input !== "object") {
    throw new Error("StoreClient 需要 { baseUrl, accessToken }");
  }
  const raw = input as StoreClientOptions & Record<string, unknown>;
  if (hasLegacyStoreOptions(raw)) {
    throw new Error("新旧配置不能同时使用；请改用 { baseUrl, accessToken }");
  }
  const baseUrl = raw.baseUrl?.trim();
  if (!baseUrl) {
    throw new Error("baseUrl 为必填项");
  }
  try {
    new URL(baseUrl);
  } catch {
    throw new Error("baseUrl 须为合法 URL");
  }
  if (raw.accessToken == null || (typeof raw.accessToken === "string" && !raw.accessToken.trim())) {
    throw new Error("accessToken 为必填项");
  }
  if (typeof raw.accessToken !== "string" && typeof raw.accessToken !== "function") {
    throw new Error("accessToken 须为字符串或函数");
  }
  return {
    baseUrl: trimSlash(baseUrl),
    accessToken: raw.accessToken,
  };
}

export async function resolveAccessToken(accessToken: AccessTokenProvider): Promise<string> {
  const token = typeof accessToken === "function" ? await accessToken() : accessToken;
  if (!token?.trim()) {
    throw new Error("需要有效的 AgentOS 用户令牌");
  }
  return token.trim();
}
