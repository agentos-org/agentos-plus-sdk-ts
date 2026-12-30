import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { AuthKitClient, type AuthorizationRequest, type TokenSet } from "agentos-plus-sdk-ts/auth";
import { shell } from "electron";
import { tokenStorePath, type DemoServerConfig } from "./server-config.js";

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

let tokens: TokenSet | null = null;
let auth: AuthKitClient | null = null;
let currentConfig: DemoServerConfig | null = null;
let pendingLogin: {
  server: Server;
  timer: ReturnType<typeof setTimeout>;
  reject: (err: Error) => void;
} | null = null;

export function currentAccessToken(): string {
  if (!tokens?.access_token) {
    throw new Error("尚未登录 AgentOS");
  }
  return tokens.access_token;
}

export function sessionView() {
  if (!tokens) {
    return null;
  }
  return {
    token_type: tokens.token_type,
    expires_in: tokens.expires_in,
    authorized: true,
  };
}

export function cancelPendingLogin(): void {
  if (!pendingLogin) {
    return;
  }
  const current = pendingLogin;
  pendingLogin = null;
  clearTimeout(current.timer);
  current.server.close();
  current.reject(new Error("授权已取消"));
}

export function loadStoredTokens(appPath: string, config: DemoServerConfig): void {
  cancelPendingLogin();
  currentConfig = config;
  auth = new AuthKitClient({ baseUrl: config.baseUrl, clientId: config.clientId });
  const path = tokenStorePath(appPath);
  if (!existsSync(path)) {
    tokens = null;
    return;
  }
  try {
    tokens = JSON.parse(readFileSync(path, "utf8")) as TokenSet;
  } catch {
    tokens = null;
  }
}

function persist(appPath: string): void {
  const path = tokenStorePath(appPath);
  mkdirSync(dirname(path), { recursive: true });
  if (!tokens) {
    writeFileSync(path, "", "utf8");
    return;
  }
  writeFileSync(path, `${JSON.stringify(tokens, null, 2)}\n`, "utf8");
}

function waitForLoopbackCallback(redirectUri: string, request: AuthorizationRequest): Promise<URL> {
  const redirect = new URL(redirectUri);
  const port = Number(redirect.port);
  return new Promise((resolve, reject) => {
    const server = createServer();
    const timer = setTimeout(() => {
      finish(() => reject(new Error("授权超时，请重新登录")));
    }, LOGIN_TIMEOUT_MS);

    const finish = (settle: () => void) => {
      if (pendingLogin?.server === server) {
        pendingLogin = null;
      }
      clearTimeout(timer);
      server.close();
      settle();
    };

    pendingLogin = {
      server,
      timer,
      reject: (err) => finish(() => reject(err)),
    };

    server.once("error", (err) => {
      finish(() => reject(err instanceof Error ? err : new Error(String(err))));
    });

    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", redirectUri);
      if (req.method !== "GET" || url.pathname !== redirect.pathname) {
        res.writeHead(404).end();
        return;
      }
      if (url.searchParams.get("state") !== request.state) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end("Invalid state");
        finish(() => reject(new Error("Invalid OAuth callback state")));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("已收到回调，请返回桌面示例查看登录结果。");
      finish(() => resolve(url));
    });

    server.listen(port, redirect.hostname, () => {
      void shell.openExternal(request.url).catch((err) => {
        finish(() => reject(err instanceof Error ? err : new Error(String(err))));
      });
    });
  });
}

export async function login(appPath: string): Promise<void> {
  if (!auth || !currentConfig) {
    throw new Error("AuthKit 未初始化");
  }
  cancelPendingLogin();
  const request = auth.getAuthorizationUrl({ redirectUri: currentConfig.redirectUri });
  const callback = await waitForLoopbackCallback(currentConfig.redirectUri, request);
  tokens = await auth.exchangeCode(callback, request);
  persist(appPath);
}

export async function refreshTokens(appPath: string): Promise<void> {
  if (!auth || !tokens?.refresh_token) {
    throw new Error("没有可刷新的令牌");
  }
  tokens = await auth.refreshToken(tokens.refresh_token);
  persist(appPath);
}

export async function logout(appPath: string): Promise<void> {
  cancelPendingLogin();
  if (auth && tokens?.access_token) {
    const client = new AuthKitClient({
      baseUrl: currentConfig?.baseUrl ?? "",
      clientId: currentConfig?.clientId,
      accessToken: tokens.access_token,
    });
    await client.logout().catch(() => undefined);
  }
  tokens = null;
  persist(appPath);
}

export function isAuthorized(): boolean {
  return Boolean(tokens?.access_token);
}
