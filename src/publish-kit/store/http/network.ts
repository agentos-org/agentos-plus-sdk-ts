import { AgentStoreError } from "../errors/index.js";

/** undici 在请求未得到响应时抛出的底层错误码（`TypeError: fetch failed` 的 cause） */
const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

export type NetworkErrorDetail = {
  code?: string;
  message: string;
};

function errorCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/** 展开 `fetch failed` 的 cause（含 Happy Eyeballs 的 AggregateError） */
export function describeNetworkError(err: unknown): NetworkErrorDetail {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined;
  const target = cause ?? err;
  if (target instanceof AggregateError && target.errors.length > 0) {
    const inner = target.errors.map((e) => describeNetworkError(e));
    return {
      code: inner.find((d) => d.code)?.code,
      message: inner.map((d) => (d.code ? `${d.code} ${d.message}` : d.message)).join("; "),
    };
  }
  const code = errorCode(target) ?? errorCode(err);
  const message = target instanceof Error ? target.message : String(target);
  return { code, message };
}

export function isFetchNetworkError(err: unknown): boolean {
  return err instanceof TypeError && err.message === "fetch failed";
}

function isTransientNetworkError(err: unknown): boolean {
  if (!isFetchNetworkError(err)) {
    return false;
  }
  const code = describeNetworkError(err).code;
  return code !== undefined && TRANSIENT_NETWORK_CODES.has(code);
}

export class NetworkError extends AgentStoreError {
  readonly url: string;
  readonly causeCode?: string;

  constructor(url: string, detail: NetworkErrorDetail, cause: unknown) {
    const origin = safeOrigin(url);
    const reason = detail.code ? `${detail.code}: ${detail.message}` : detail.message;
    super(`无法连接商店服务 ${origin}（${reason}）`, "unknown", "NETWORK_ERROR");
    this.name = "NetworkError";
    this.url = url;
    this.causeCode = detail.code;
    (this as Error & { cause?: unknown }).cause = cause;
  }
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

export type NetworkRetryOptions = {
  /** 额外重试次数（不含首次） */
  retries?: number;
  baseDelayMs?: number;
};

/**
 * 发起 fetch；网络层失败时按退避重试，最终失败抛出带底层原因的 {@link NetworkError}。
 * 仅用于重放无副作用或重放后由服务端幂等拒绝的请求（如 OAuth token 端点）。
 */
export async function fetchWithNetworkRetry(
  url: string,
  init: RequestInit,
  opts: NetworkRetryOptions = {},
): Promise<Response> {
  const retries = opts.retries ?? 2;
  const baseDelayMs = opts.baseDelayMs ?? 400;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (!isFetchNetworkError(err)) {
        throw err;
      }
      if (attempt >= retries || !isTransientNetworkError(err) || init.signal?.aborted) {
        throw new NetworkError(url, describeNetworkError(err), err);
      }
      await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt));
    }
  }
}

/** 单次 fetch，失败时仅补充底层原因，不重试 */
export async function fetchWithNetworkDiagnostics(url: string, init: RequestInit): Promise<Response> {
  return fetchWithNetworkRetry(url, init, { retries: 0 });
}
