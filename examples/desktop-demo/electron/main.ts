import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import {
  StoreClient,
  AgentStoreError,
  AuthError,
  PreflightFailedError,
  StoreApiError,
  collectPreflightIssuesForSubmission,
} from "agentos-plus-sdk-ts/publish/store";
import {
  currentAccessToken,
  isAuthorized,
  loadStoredTokens,
  cancelPendingLogin,
  login as loginAuth,
  logout as logoutAuth,
  refreshTokens,
  sessionView as authSessionView,
} from "./demo-auth.js";
import {
  agentOsVersionListPlatform,
  buildDemoIdentityPreflight,
  buildPreflightSubmissions,
  buildSubmissionPlatforms,
  type DemoPublishInput,
  type DemoPlatformCode,
} from "./demo-publish.js";
import {
  identityDraftFromAppDetail,
  pendingReviewTargetsFromAppDetail,
  platformDraftFromDetail,
  suggestedVersionFromDetail,
  type DemoPendingReviewTarget,
} from "./demo-app-listing.js";
import { storeObjectKeyRef } from "agentos-plus-sdk-ts/publish/store";
import { pollReviewStatuses, reviewStatusLabel } from "./review-poll.js";
import {
  DEMO_DEFAULT_AGENTOS_BASE_URL,
  DEMO_DEFAULT_AGENTOS_CLIENT_ID,
  DEMO_DEFAULT_AGENTOS_REDIRECT_URI,
  loadDemoServerConfig,
  normalizeDemoServerConfig,
  saveDemoServerConfig,
  type DemoServerConfig,
} from "./server-config.js";

function loadDotEnv(): void {
  const envPath = join(app.getAppPath(), ".env");
  if (!existsSync(envPath)) {
    return;
  }
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv();

function createStoreClient(server: DemoServerConfig): StoreClient {
  loadStoredTokens(app.getAppPath(), server);
  return new StoreClient({
    baseUrl: server.baseUrl,
    accessToken: () => currentAccessToken(),
  });
}

let demoServer = loadDemoServerConfig(app.getAppPath());
let storeClient = createStoreClient(demoServer);

function applyDemoServerConfig(next: DemoServerConfig): DemoServerConfig {
  const normalized = normalizeDemoServerConfig(next);
  stopActiveReviewPoll();
  saveDemoServerConfig(app.getAppPath(), normalized);
  storeClient.dispose();
  demoServer = normalized;
  storeClient = createStoreClient(normalized);
  return normalized;
}

function electronRoot(...parts: string[]): string {
  return join(app.getAppPath(), "electron", ...parts);
}

function fixturesPath(...parts: string[]): string {
  return join(app.getAppPath(), "fixtures", ...parts);
}

function defaultFixturePath(...parts: string[]): string {
  const path = fixturesPath(...parts);
  return existsSync(path) ? path : "";
}

function storeAssetPreviewUrl(path?: string | null): string {
  const trimmed = path?.trim() ?? "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}

function sessionView(): Record<string, unknown> | null {
  return authSessionView();
}

function pushProgress(message: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("storeClient:progress", message);
  }
}

/** 从 GET /dev/apps/{id} 取出各平台汇总与版本列表，供 demo 展示 */
function developerAppPlatformSnapshot(detail: Record<string, unknown>): {
  status: unknown;
  listingStatus: unknown;
  platforms: unknown[];
  versions: unknown[];
} {
  return {
    status: detail.status ?? null,
    listingStatus: detail.listingStatus ?? null,
    platforms: Array.isArray(detail.platforms) ? detail.platforms : [],
    versions: Array.isArray(detail.versions) ? detail.versions : [],
  };
}

let activeReviewPoll: AbortController | null = null;

function stopActiveReviewPoll(): void {
  activeReviewPoll?.abort();
  activeReviewPoll = null;
}

let ensureAppGeneration = 0;
let listAppsGeneration = 0;

function ensureAppCancelledResponse(): {
  ok: false;
  cancelled: true;
  message: string;
  code: string;
} {
  return {
    ok: false,
    cancelled: true,
    message: "已取消（已开始新的定位/创建）",
    code: "DEMO_OPERATION_CANCELLED",
  };
}

function reauthMessage(message: string | undefined): string {
  const text = message?.trim();
  if (text && !/未登录|登录已失效|重新登录|刷新令牌/.test(text)) {
    return `${text.replace(/[。．.]$/, "")}。请到「会话」页重新登录 AgentOS`;
  }
  return "登录已失效，请到「会话」页重新登录 AgentOS";
}

function formatError(err: unknown): {
  message: string;
  code?: string;
  actionUrl?: string;
  actionKind?: string;
  issues?: unknown;
} {
  if (err instanceof PreflightFailedError) {
    return {
      message: err.message,
      code: "PREFLIGHT_FAILED",
      issues: err.issues,
    };
  }
  if (err instanceof AuthError || (err instanceof AgentStoreError && err.category === "reauth_required")) {
    return {
      message: reauthMessage(err.message),
      code: err.code ?? "401",
    };
  }
  if (err instanceof StoreApiError || err instanceof AgentStoreError) {
    return {
      message: err.message,
      code: err.code,
    };
  }
  if (err instanceof Error) {
    return { message: err.message };
  }
  return { message: String(err) };
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 980,
    height: 860,
    minWidth: 760,
    minHeight: 640,
    title: "Agent Store SDK 桌面示例",
    webPreferences: {
      preload: electronRoot("preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(electronRoot("renderer", "index.html"));
  return win;
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("before-quit", () => {
  stopActiveReviewPoll();
  cancelPendingLogin();
  storeClient.dispose();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

ipcMain.handle("storeClient:getServerConfig", () => {
  const current = {
    baseUrl: demoServer.baseUrl,
    clientId: demoServer.clientId,
    redirectUri: demoServer.redirectUri,
  };
  return {
    current,
    defaults: {
      baseUrl: DEMO_DEFAULT_AGENTOS_BASE_URL,
      clientId: DEMO_DEFAULT_AGENTOS_CLIENT_ID,
      redirectUri: DEMO_DEFAULT_AGENTOS_REDIRECT_URI,
    },
  };
});

ipcMain.handle(
  "storeClient:applyServerConfig",
  (
    _ev,
    payload: {
      baseUrl?: string;
      clientId?: string;
      redirectUri?: string;
    },
  ) => {
    try {
      const applied = applyDemoServerConfig({
        baseUrl: payload.baseUrl ?? "",
        clientId: payload.clientId ?? "",
        redirectUri: payload.redirectUri ?? "",
      });
      return {
        ok: true,
        config: applied,
        authorized: isAuthorized(),
      };
    } catch (err) {
      return { ok: false, ...formatError(err) };
    }
  },
);

ipcMain.handle("storeClient:getDefaults", () => ({
  iconPath: defaultFixturePath("icon.png"),
  screenshotPaths: [defaultFixturePath("screenshot.png")].filter(Boolean),
  fixturesDir: fixturesPath(),
  hostOs: process.platform,
  samples: {
    macosApp: defaultFixturePath("macos", "DemoApp.app"),
    macosZip: defaultFixturePath("artifacts", "macos-demo.zip"),
    windowsExe: defaultFixturePath("windows", "Demo.exe"),
    windowsZip: defaultFixturePath("artifacts", "windows-demo.zip"),
    agentosPayload: defaultFixturePath("agentos-payload"),
  },
}));

ipcMain.handle("storeClient:getMeta", () => ({
  baseUrl: demoServer.baseUrl,
  clientId: demoServer.clientId,
  redirectUri: demoServer.redirectUri,
  authorized: isAuthorized(),
}));

ipcMain.handle("storeClient:getState", () => ({ ok: true, session: sessionView() }));

ipcMain.handle("storeClient:login", async () => {
  try {
    await loginAuth(app.getAppPath());
    return { ok: true, session: sessionView() };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle("storeClient:refreshToken", async () => {
  try {
    await refreshTokens(app.getAppPath());
    return { ok: true, session: sessionView() };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle("storeClient:whoami", async () => {
  try {
    const me = await storeClient.developer.getMe();
    return { ok: true, me };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle("storeClient:logout", async () => {
  try {
    await logoutAuth(app.getAppPath());
    return { ok: true, session: null };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle(
  "storeClient:openProfile",
  async (_ev, payload?: { displayName?: string; bundleIdPrefix?: string }) => {
    let me: { displayName?: string; bundleIdPrefix?: string } | undefined;
    try {
      me = await storeClient.developer.getMe();
      const displayName = payload?.displayName?.trim();
      const bundleIdPrefix = payload?.bundleIdPrefix?.trim();
      if (displayName && displayName !== me.displayName) {
        me = await storeClient.developer.setDisplayName(displayName);
      }
      if (bundleIdPrefix && bundleIdPrefix !== me.bundleIdPrefix) {
        me = await storeClient.developer.setBundleIdPrefix(bundleIdPrefix);
      }
      if (!me.displayName || !me.bundleIdPrefix) {
        return {
          ok: false,
          message: "请填写显示名称和 Bundle ID 前缀后再保存",
          code: "DEVELOPER_PROFILE_INCOMPLETE",
          me,
        };
      }
      return { ok: true, me };
    } catch (err) {
      return { ok: false, me, ...formatError(err) };
    }
  },
);

ipcMain.handle("storeClient:listApps", async () => {
  const generation = ++listAppsGeneration;
  const stillActive = () => generation === listAppsGeneration;
  try {
    if (generation > 1) {
      pushProgress("已取消上一次刷新应用列表，重新开始…");
    }
    pushProgress("刷新应用列表…");
    const apps = await storeClient.apps.listApps();
    if (!stillActive()) {
      return ensureAppCancelledResponse();
    }
    pushProgress(`已加载 ${apps.length} 个应用`);
    return { ok: true, apps };
  } catch (err) {
    if (!stillActive()) {
      return ensureAppCancelledResponse();
    }
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle("storeClient:listAgentOsVersions", async (_ev, platform: string) => {
  try {
    const versions = await storeClient.developer.listAgentOsVersions(platform);
    return { ok: true, versions };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle("storeClient:listCategories", async () => {
  try {
    const categories = await storeClient.apps.listCategories();
    return { ok: true, categories };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle(
  "storeClient:pickFile",
  async (
    _ev,
    opts: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
      multi?: boolean;
    },
  ) => {
    const result = await dialog.showOpenDialog({
      title: opts.title ?? "选择文件",
      properties: opts.multi ? ["openFile", "multiSelections"] : ["openFile"],
      filters: opts.filters,
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, path: result.filePaths[0], paths: result.filePaths };
  },
);

ipcMain.handle("storeClient:pickDirectory", async (_ev, opts: { title?: string }) => {
  const result = await dialog.showOpenDialog({
    title: opts.title ?? "选择目录",
    properties: ["openDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { ok: false, canceled: true };
  }
  return { ok: true, path: result.filePaths[0] };
});

async function resolveArtifactForPreflight(input: DemoPublishInput, _bundleId: string): Promise<string | undefined> {
  if (input.platform === "WEB") return undefined;
  return input.installerPath;
}

ipcMain.handle(
  "storeClient:configureWebOAuth",
  async (
    _ev,
    payload: {
      appId: number | string;
      callbackUrl: string[];
      logoutNotifyUrl?: string;
    },
  ) => {
    try {
      pushProgress("登记 Web 登录回调并生成 OAuth 凭据…");
      const credentials = await storeClient.webOAuth.configure(payload.appId, {
        callbackUrl: payload.callbackUrl,
        logoutNotifyUrl: payload.logoutNotifyUrl,
      });
      pushProgress(`Web OAuth 已配置 clientId=${credentials.clientId}`);
      return { ok: true, credentials };
    } catch (err) {
      const formatted = formatError(err);
      pushProgress(`Web OAuth 失败: ${formatted.message}`);
      return { ok: false, ...formatted };
    }
  },
);

ipcMain.handle(
  "storeClient:updateWebOAuthCallback",
  async (
    _ev,
    payload: {
      appId: number | string;
      callbackUrl: string[];
      logoutNotifyUrl?: string;
    },
  ) => {
    try {
      pushProgress("更新 Web 登录回调与退出登录通知地址…");
      const callback = await storeClient.webOAuth.updateCallback(payload.appId, {
        callbackUrl: payload.callbackUrl,
        logoutNotifyUrl: payload.logoutNotifyUrl,
      });
      pushProgress("Web 回调地址已更新");
      return { ok: true, callback };
    } catch (err) {
      const formatted = formatError(err);
      pushProgress(`更新 Web 回调地址失败: ${formatted.message}`);
      return { ok: false, ...formatted };
    }
  },
);

ipcMain.handle("storeClient:rotateWebOAuthSecret", async (_ev, appId: number | string) => {
  try {
    pushProgress("轮换 Web OAuth Client Secret（旧密钥将立即失效）…");
    const credentials = await storeClient.webOAuth.rotateSecret(appId);
    pushProgress(`Client Secret 已重置 clientId=${credentials.clientId}`);
    return { ok: true, credentials };
  } catch (err) {
    const formatted = formatError(err);
    pushProgress(`重置 Web OAuth 密钥失败: ${formatted.message}`);
    return { ok: false, ...formatted };
  }
});

ipcMain.handle(
  "storeClient:ensureApp",
  async (
    _ev,
    input: Pick<DemoPublishInput, "appName" | "bundleIdSuffix" | "chineseAlias">,
  ) => {
    const generation = ++ensureAppGeneration;
    const stillActive = () => generation === ensureAppGeneration;
    try {
      if (generation > 1) {
        pushProgress("已取消上一次定位/创建，重新开始…");
      }
      pushProgress(
        "检查开发者资料…",
      );
      let me = await storeClient.developer.getMe();
      if (!me.displayName || !me.bundleIdPrefix) {
        return {
          ok: false,
          message: "开发者资料不完整，请先在会话页设置显示名称和 Bundle ID 前缀",
          code: "DEVELOPER_PROFILE_INCOMPLETE",
        };
      }
      me = await storeClient.developer.assertProfileComplete();
      if (!stillActive()) {
        return ensureAppCancelledResponse();
      }
      const bundleId = `${me.bundleIdPrefix}.${input.bundleIdSuffix.trim()}`;
      pushProgress(`定位应用: ${bundleId}…`);
      const result = await storeClient.apps.ensureApp({
        bundleId,
        bundleIdSuffix: input.bundleIdSuffix.trim(),
        appName: input.appName.trim(),
        chineseAlias: input.chineseAlias?.trim() || undefined,
      });
      if (!stillActive()) {
        return ensureAppCancelledResponse();
      }
      pushProgress(result.created ? `已创建应用 appId=${result.appId}` : `已定位应用 appId=${result.appId}`);
      let storeAppName: string | undefined;
      let storePlatformSnapshot: ReturnType<typeof developerAppPlatformSnapshot> | undefined;
      let identityDraft: ReturnType<typeof identityDraftFromAppDetail> | undefined;
      let pendingReviews: DemoPendingReviewTarget[] = [];
      if (!result.created) {
        const detail = await storeClient.apps.getApp(result.appId);
        if (!stillActive()) {
          return ensureAppCancelledResponse();
        }
        const listing = typeof detail.listingAppName === "string" ? detail.listingAppName.trim() : "";
        const display = typeof detail.name === "string" ? detail.name.trim() : "";
        storeAppName = listing || display || undefined;
        storePlatformSnapshot = developerAppPlatformSnapshot(detail);
        identityDraft = identityDraftFromAppDetail(detail);
        pendingReviews = pendingReviewTargetsFromAppDetail(result.appId, detail);
        pushProgress("GET /dev/apps 各平台信息:");
        pushProgress(JSON.stringify(storePlatformSnapshot, null, 2));
      }
      if (!stillActive()) {
        return ensureAppCancelledResponse();
      }
      return { ok: true, ...result, storeAppName, storePlatformSnapshot, identityDraft, pendingReviews };
    } catch (err) {
      if (!stillActive()) {
        return ensureAppCancelledResponse();
      }
      return { ok: false, ...formatError(err) };
    }
  },
);

ipcMain.handle("storeClient:packageOnly", async (_ev, input: DemoPublishInput) => {
  try {
    const me = await storeClient.developer.assertProfileComplete();
    const bundleId = `${me.bundleIdPrefix}.${input.bundleIdSuffix}`;
    pushProgress("仅打包（不提交）…");
    const platforms = await buildSubmissionPlatforms(storeClient, input, bundleId, pushProgress);
    const artifact = platforms[0]?.package;
    if (!artifact) {
      throw new Error("WEB 平台无需打包");
    }
    return { ok: true, artifact };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

function requireDemoAppId(input: DemoPublishInput): number | string {
  const raw = input.appId;
  if (raw == null || String(raw).trim() === "") {
    throw new Error("请先点击「定位 / 创建应用」获取 appId");
  }
  return raw;
}

ipcMain.handle(
  "storeClient:loadPublishDraft",
  async (_ev, payload: { appId: number | string; platform: DemoPlatformCode }) => {
    try {
      const detail = await storeClient.apps.getApp(payload.appId);
      const identity = identityDraftFromAppDetail(detail);
      const platformDraft = platformDraftFromDetail(detail, payload.platform);
      const iconAssetKey = identity.iconAssetKey;
      const screenshots = platformDraft.screenshots.map((shot) => ({
        assetKey: shot.assetKey,
        previewUrl: storeAssetPreviewUrl(shot.assetKey),
        path: storeObjectKeyRef(shot.assetKey),
      }));
      return {
        ok: true,
        suggestedVersion: suggestedVersionFromDetail(detail, payload.platform),
        identity,
        iconAssetKey,
        iconPreviewUrl: storeAssetPreviewUrl(iconAssetKey) || undefined,
        iconPath: iconAssetKey ? storeObjectKeyRef(iconAssetKey) : undefined,
        platformDraft: {
          ...platformDraft,
          screenshots,
        },
      };
    } catch (err) {
      return { ok: false, ...formatError(err) };
    }
  },
);

ipcMain.handle("storeClient:getLocalImagePreview", async (_ev, filePath: string) => {
  try {
    const trimmed = filePath?.trim();
    if (!trimmed) {
      return { ok: false, message: "路径为空" };
    }
    const buf = readFileSync(trimmed);
    const lower = trimmed.toLowerCase();
    const mime = lower.endsWith(".png")
      ? "image/png"
      : lower.endsWith(".webp")
        ? "image/webp"
        : "image/jpeg";
    const dataUrl = `data:${mime};base64,${buf.toString("base64")}`;
    return { ok: true, dataUrl };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("storeClient:preflight", async (_ev, input: DemoPublishInput) => {
  try {
    const me = await storeClient.developer.assertProfileComplete();
    const bundleId = `${me.bundleIdPrefix}.${input.bundleIdSuffix}`;
    const appId = requireDemoAppId(input);
    let artifactPath: string | undefined;
    if (input.platform !== "WEB" && input.artifactMode === "package") {
      artifactPath = await resolveArtifactForPreflight(input, bundleId);
    }

    const detail = await storeClient.apps.getApp(appId);
    const issues = await collectPreflightIssuesForSubmission(
      { apps: storeClient.apps, developer: storeClient.developer },
      {
        bundleId,
        bundleIdPrefix: me.bundleIdPrefix,
        bundleIdSuffix: input.bundleIdSuffix,
        identity: {
          ...buildDemoIdentityPreflight(input),
          hasIconOnStore: Boolean(detail.iconAssetKey),
        },
        submissions: buildPreflightSubmissions(input, artifactPath),
      },
      appId,
    );
    return { ok: issues.length === 0, issues };
  } catch (err) {
    return { ok: false, ...formatError(err) };
  }
});

ipcMain.handle(
  "storeClient:pollReview",
  async (
    _ev,
    payload: {
      platformVersionId: number | string;
      appId?: number | string;
      platform?: string;
      version?: string;
      platformVersionIds?: Array<number | string>;
      intervalMs?: number;
      fixedInterval?: boolean;
      tracks?: Array<{
        platformVersionId: number | string;
        appId?: number | string;
        platform?: string;
        version?: string;
      }>;
    },
  ) => {
    stopActiveReviewPoll();
    const controller = new AbortController();
    activeReviewPoll = controller;
    try {
      pushProgress("开始轮询审核状态…");
      const tracks =
        payload.tracks ??
        (payload.platformVersionIds ?? [payload.platformVersionId]).map((id) => ({
          platformVersionId: id,
          appId: payload.appId,
          platform: payload.platform,
          version: payload.version,
        }));
      const reviews = await pollReviewStatuses(storeClient.apps, tracks, {
        signal: controller.signal,
        intervalMs: payload.intervalMs,
        fixedInterval: payload.fixedInterval,
        onProgress: (message) => pushProgress(message),
        onSettled: (result) => {
          for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send("storeClient:reviewSettled", result);
          }
        },
      });
      const review = reviews.length === 1 ? reviews[0] : undefined;
      if (review) {
        if (review.timedOut) {
          pushProgress("轮询超时，请在开发者控制台查看最新状态");
        } else if (review.reviewStatus === "PUBLISHED") {
          pushProgress("审核已通过");
        } else if (review.reviewStatus === "REJECTED") {
          pushProgress(`审核未通过: ${reviewStatusLabel(review.reviewStatus)}`);
        } else {
          pushProgress(`审核结束: ${reviewStatusLabel(review.reviewStatus)}`);
        }
      } else {
        pushProgress(`已完成 ${reviews.length} 条审核状态轮询`);
      }
      return { ok: true, review, reviews };
    } catch (err) {
      const formatted = formatError(err);
      if (formatted.message.includes("已取消")) {
        if (activeReviewPoll === controller) {
          pushProgress("已停止审核状态轮询");
        }
        return { ok: false, canceled: true, message: formatted.message };
      }
      pushProgress(`轮询失败: ${formatted.message}`);
      return { ok: false, ...formatted };
    } finally {
      if (activeReviewPoll === controller) {
        activeReviewPoll = null;
      }
    }
  },
);

ipcMain.handle("storeClient:stopPollReview", async () => {
  const wasActive = activeReviewPoll != null;
  stopActiveReviewPoll();
  if (wasActive) {
    pushProgress("已停止审核状态轮询");
  }
  return { ok: true };
});

const DEMO_PLATFORM_LABELS: Record<string, string> = {
  MAC: "macOS",
  WINDOWS: "Windows",
  LINUX: "AgentOS",
  WEB: "Web",
};

function pendingReviewLabel(target: DemoPendingReviewTarget): string {
  const platform = DEMO_PLATFORM_LABELS[target.platform] ?? target.platform;
  return target.version ? `${platform} ${target.version}` : platform;
}

ipcMain.handle(
  "storeClient:cancelReview",
  async (_ev, payload: { targets: DemoPendingReviewTarget[] }) => {
    const targets = (payload?.targets ?? []).filter((t) => t?.appId != null && t.platform);
    if (targets.length === 0) {
      return { ok: false, message: "没有可撤销的待审核版本" };
    }
    const labels = targets.map(pendingReviewLabel);
    const buttons = [...labels.map((label) => `撤销 ${label}`)];
    const allIndex = targets.length > 1 ? buttons.push("全部撤销") - 1 : -1;
    const cancelIndex = buttons.push("取消") - 1;
    const confirm = await dialog.showMessageBox({
      type: "warning",
      buttons,
      defaultId: cancelIndex,
      cancelId: cancelIndex,
      title: "撤销审核",
      message:
        targets.length > 1
          ? `当前有 ${targets.length} 个平台待审核，请选择要撤销的版本`
          : `确认撤销 ${labels[0]} 的待审核版本？`,
      detail: "撤销后该版本将失效，并退出审核队列。",
    });
    if (confirm.response === cancelIndex) {
      return { ok: false, canceled: true, message: "已取消" };
    }
    const selected = confirm.response === allIndex ? targets : [targets[confirm.response]];

    const cancelled: DemoPendingReviewTarget[] = [];
    const failed: Array<{ target: DemoPendingReviewTarget; message: string; code?: string }> = [];
    for (const target of selected) {
      const label = pendingReviewLabel(target);
      try {
        pushProgress(`正在撤销 ${label} 的审核…`);
        await storeClient.apps.cancelPlatformReview(target.appId, target.platform);
        pushProgress(`${label} 审核已撤销`);
        cancelled.push(target);
      } catch (err) {
        const formatted = formatError(err);
        pushProgress(`${label} 撤销失败: ${formatted.message}`);
        failed.push({ target, message: formatted.message, code: formatted.code });
      }
    }
    return {
      ok: failed.length === 0,
      cancelled,
      failed,
      message: failed.map((f) => `${pendingReviewLabel(f.target)}: ${f.message}`).join("；") || undefined,
    };
  },
);

ipcMain.handle("storeClient:submit", async (_ev, input: DemoPublishInput) => {
  try {
    const me = await storeClient.developer.assertProfileComplete();
    const bundleId = `${me.bundleIdPrefix}.${input.bundleIdSuffix}`;
    const appId = requireDemoAppId(input);

    const confirm = await dialog.showMessageBox({
      type: "question",
      buttons: ["提交审核", "取消"],
      defaultId: 0,
      cancelId: 1,
      title: "确认发布",
      message: `将向商店提交「${input.appName}」(${bundleId})`,
      detail: `appId: ${appId}  平台: ${input.platform}  版本: ${input.version}  模式: ${input.artifactMode}`,
    });
    if (confirm.response !== 0) {
      return { ok: false, canceled: true, message: "已取消" };
    }

    pushProgress("开始发布…");
    const platforms = await buildSubmissionPlatforms(storeClient, input, bundleId, pushProgress);

    const result = await storeClient.submission.submit({
      appId,
      appName: input.appName,
      bundleIdSuffix: input.bundleIdSuffix,
      bundleId,
      iconPath: input.iconPath,
      preflight: {
        identity: buildDemoIdentityPreflight(input),
      },
      platforms,
      onProgress: (message) => pushProgress(message),
    });

    pushProgress("发布完成");
    return { ok: true, result };
  } catch (err) {
    const formatted = formatError(err);
    pushProgress(`失败: ${formatted.message}`);
    return { ok: false, ...formatted };
  }
});