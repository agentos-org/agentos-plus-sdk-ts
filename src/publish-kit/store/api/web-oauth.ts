import type { HttpClient } from "../http/client.js";
import { AgentStoreError } from "../errors/index.js";

const CALLBACK_URLS_MAX_TOTAL_LENGTH = 4096;

export type ConfigureWebOAuthInput = {
  /** 登录回调地址（可多个）；SDK 会拼接为英文逗号分隔字符串提交后端 */
  callbackUrl: string[];
  /** 退出登录通知地址（可选） */
  logoutNotifyUrl?: string;
};

export type WebOAuthCredentials = {
  /** 与商店应用 ID 相同，供 AgentOS OAuth 使用 */
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  logoutNotifyUrl?: string;
};

type WebOAuthSecretApiResult = {
  appSecret?: string | null;
  created: boolean;
};

export function isValidHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    return false;
  }
  try {
    const url = new URL(trimmed);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export function isValidSingleHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.includes(",") || trimmed.includes("，")) {
    return false;
  }
  if (/\s/u.test(trimmed)) {
    return false;
  }
  return isValidHttpUrl(trimmed);
}

/** 规范化并校验配置入参（与开发者控制台 Web OAuth 弹窗规则一致） */
export function normalizeConfigureWebOAuthInput(input: ConfigureWebOAuthInput): {
  callbackUrl: string;
  logoutNotifyUrl?: string;
} {
  if (!Array.isArray(input.callbackUrl)) {
    throw new AgentStoreError("登录回调地址须为字符串数组", "validation_failed", "WEB_CALLBACK_INVALID");
  }
  const callbackUrl = input.callbackUrl
    .map((part) => part.trim())
    .filter(Boolean)
    .join(",");
  if (!callbackUrl) {
    throw new AgentStoreError("请输入登录回调地址", "validation_failed", "WEB_CALLBACK_REQUIRED");
  }
  if (callbackUrl.length > CALLBACK_URLS_MAX_TOTAL_LENGTH) {
    throw new AgentStoreError(
      "登录回调地址合计不能超过 4096 个字符",
      "validation_failed",
      "WEB_CALLBACK_TOO_LONG",
    );
  }
  for (const part of callbackUrl.split(",")) {
    if (!isValidSingleHttpUrl(part)) {
      throw new AgentStoreError(`登录回调地址无效: ${part}`, "validation_failed", "WEB_CALLBACK_INVALID");
    }
  }

  const logoutRaw = input.logoutNotifyUrl?.trim();
  let logoutNotifyUrl: string | undefined;
  if (logoutRaw) {
    if (!isValidSingleHttpUrl(logoutRaw)) {
      throw new AgentStoreError("退出登录通知地址无效", "validation_failed", "WEB_LOGOUT_NOTIFY_INVALID");
    }
    logoutNotifyUrl = logoutRaw;
  }

  return { callbackUrl, logoutNotifyUrl };
}

export class WebOAuthApi {
  /** 已生成但因回调登记失败尚未交给调用方的密钥，仅保存在内存中供重试 */
  private readonly pendingSecrets = new Map<string, string>();
  private readonly operations = new Map<string, Promise<unknown>>();

  constructor(private readonly http: HttpClient) {}

  private async serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(id);
    const current = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(operation);
    this.operations.set(id, current);
    try {
      return await current;
    } finally {
      if (this.operations.get(id) === current) {
        this.operations.delete(id);
      }
    }
  }

  /**
   * 在提交 WEB 平台审核前单独调用：登记登录回调与退出通知，并向 AgentOS 同步；
   * 首次调用会生成 client secret 明文（仅此次返回，请妥善保存）。
   */
  async configure(
    appId: number | string,
    input: ConfigureWebOAuthInput,
  ): Promise<WebOAuthCredentials> {
    const id = String(appId).trim();
    if (!id) {
      throw new AgentStoreError("应用 ID 不能为空", "validation_failed");
    }
    const { callbackUrl, logoutNotifyUrl } = normalizeConfigureWebOAuthInput(input);

    return this.serialize(id, async () => {
      // 必须先获取密钥：登记回调时，后端会为尚无密钥的应用自动生成密钥并丢弃明文。
      let clientSecret = this.pendingSecrets.get(id);
      if (!clientSecret) {
        const secretResult = await this.http.fetchApi<WebOAuthSecretApiResult>(
          `/dev/apps/${id}/platforms/WEB/oauth-secret`,
          { method: "POST", body: {} },
        );
        clientSecret = secretResult.appSecret?.trim();
        if (clientSecret) {
          this.pendingSecrets.set(id, clientSecret);
        }
      }

      await this.http.fetchApi<void>(`/dev/apps/${id}/platforms/WEB/callback`, {
        method: "PUT",
        body: {
          callbackUrl,
          logoutNotifyUrl: logoutNotifyUrl ?? null,
        },
      });

      if (!clientSecret) {
        throw new AgentStoreError(
          "该应用已存在 Web OAuth 密钥，无法再次明文展示。若需新密钥，请先调用 rotateSecret。",
          "validation_failed",
          "WEB_OAUTH_SECRET_ALREADY_EXISTS",
        );
      }

      this.pendingSecrets.delete(id);
      return {
        clientId: id,
        clientSecret,
        callbackUrl,
        ...(logoutNotifyUrl ? { logoutNotifyUrl } : {}),
      };
    });
  }

  /**
   * 更新已配置应用的登录回调与退出登录通知地址，并向 AgentOS 同步；保留现有 Client Secret。
   * 首次配置请使用 configure，以获取 Client Secret。
   * 未传入或传入空的 logoutNotifyUrl 会清除已有的退出登录通知地址。
   */
  async updateCallback(
    appId: number | string,
    input: ConfigureWebOAuthInput,
  ): Promise<{ callbackUrl: string; logoutNotifyUrl?: string }> {
    const id = String(appId).trim();
    if (!id) {
      throw new AgentStoreError("应用 ID 不能为空", "validation_failed");
    }
    const { callbackUrl, logoutNotifyUrl } = normalizeConfigureWebOAuthInput(input);

    return this.serialize(id, async () => {
      await this.http.fetchApi<void>(`/dev/apps/${id}/platforms/WEB/callback`, {
        method: "PUT",
        body: {
          callbackUrl,
          logoutNotifyUrl: logoutNotifyUrl ?? null,
        },
      });
      return {
        callbackUrl,
        ...(logoutNotifyUrl ? { logoutNotifyUrl } : {}),
      };
    });
  }

  /** 轮换 Web OAuth 密钥（会向 AgentOS 重新同步，需已配置登录回调） */
  async rotateSecret(appId: number | string): Promise<{ clientId: string; clientSecret: string }> {
    const id = String(appId).trim();
    if (!id) {
      throw new AgentStoreError("应用 ID 不能为空", "validation_failed");
    }
    return this.serialize(id, () => this.rotateSecretNow(id));
  }

  private async rotateSecretNow(id: string): Promise<{ clientId: string; clientSecret: string }> {
    const secretResult = await this.http.fetchApi<WebOAuthSecretApiResult>(
      `/dev/apps/${id}/platforms/WEB/oauth-secret/reset`,
      { method: "POST", body: {} },
    );
    const clientSecret = secretResult.appSecret?.trim();
    if (!clientSecret) {
      throw new AgentStoreError("未能获取新的 Web OAuth 密钥", "unknown", "WEB_OAUTH_SECRET_RESET_FAILED");
    }
    this.pendingSecrets.delete(id);
    return { clientId: id, clientSecret };
  }
}