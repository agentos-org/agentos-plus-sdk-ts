import type { StoreConfig } from "../config/index.js";
import { resolveAccessToken } from "../config/index.js";
import { AuthError, StoreApiError } from "../errors/index.js";
import { fetchWithNetworkDiagnostics } from "./network.js";
import { publishStoreUrl } from "./paths.js";

export type JsonRequestInit = Omit<RequestInit, "body"> & {
  body?: unknown;
  skipAuth?: boolean;
};

export type HttpClientDeps = {
  config: StoreConfig;
};

type PlusErrorBody = {
  error?: string;
  code?: string | number;
  msg?: string;
  message?: string;
};

export class HttpClient {
  constructor(private readonly deps: HttpClientDeps) {}

  dispose(): void {
    // 统一登录后不再维护商店会话或浏览器恢复轮询
  }

  async fetchApi<T>(path: string, init: JsonRequestInit = {}): Promise<T> {
    const res = await this.request(path, {
      ...init,
      headers: init.headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    }, init.body !== undefined);
    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    if (!text) {
      if (res.ok) {
        return undefined as T;
      }
      throw this.toError(path, res.status, null);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      if (!res.ok) {
        throw this.toError(path, res.status, null);
      }
      throw new StoreApiError(`API 响应无法解析: ${path}`, res.status, "INVALID_RESPONSE");
    }
    if (!res.ok) {
      throw this.toError(path, res.status, json);
    }
    if (isApiEnvelope(json)) {
      if (!json.success) {
        throw new StoreApiError(
          firstErrorText(json.message ?? undefined, json.error ?? undefined) ?? `API 请求失败: ${path}`,
          res.status,
          json.code != null ? String(json.code) : undefined,
        );
      }
      return json.data as T;
    }
    return json as T;
  }

  async fetchRaw(
    path: string,
    init: RequestInit & { auth?: boolean } = {},
  ): Promise<Response> {
    const res = await this.request(path, init, false, init.auth !== false);
    if (!res.ok) {
      let payload: unknown = null;
      try {
        payload = await res.clone().json();
      } catch {
        payload = null;
      }
      throw this.toError(path, res.status, payload);
    }
    return res;
  }

  private async request(
    path: string,
    init: RequestInit,
    jsonBody: boolean,
    withAuth = true,
  ): Promise<Response> {
    const url = publishStoreUrl(this.deps.config.baseUrl, path);
    const headers = new Headers(init.headers);
    if (!headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }
    if (jsonBody && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (withAuth && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${await resolveAccessToken(this.deps.config.accessToken)}`);
    }
    return fetchWithNetworkDiagnostics(url, {
      ...init,
      headers,
      redirect: "error",
    });
  }

  private toError(path: string, status: number, payload: unknown): StoreApiError | AuthError {
    const body = payload && typeof payload === "object" ? payload as PlusErrorBody : null;
    const code = body?.code != null ? String(body.code) : undefined;
    const extracted = firstErrorText(body?.error, body?.msg, body?.message);
    if (status === 401) {
      return new AuthError(
        extracted ?? "未登录或登录已失效，请刷新令牌或重新登录",
        "reauth_required",
        code ?? "401",
      );
    }
    return new StoreApiError(extracted ?? `API 请求失败: ${path}`, status, code);
  }
}

function firstErrorText(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const text = value?.trim();
    if (text) {
      return text;
    }
  }
  return undefined;
}

type ApiEnvelope = {
  success: boolean;
  data?: unknown;
  message?: string | null;
  error?: string | null;
  code?: string | number | null;
};

function isApiEnvelope(value: unknown): value is ApiEnvelope {
  return Boolean(value && typeof value === "object" && "success" in value
    && typeof (value as { success?: unknown }).success === "boolean");
}
