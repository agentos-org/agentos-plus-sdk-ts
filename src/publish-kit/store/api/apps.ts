import type { HttpClient } from "../http/client.js";
import type { AppSummary, StoreCategory } from "../http/types.js";

export type CreateAppBody = {
  appName: string;
  chineseAlias?: string;
  bundleIdSuffix: string;
};

export type EnsureAppInput = {
  bundleId: string;
  bundleIdSuffix: string;
  appName: string;
  chineseAlias?: string;
};

export type EnsureAppResult = {
  appId: number | string;
  bundleId: string;
  /** 本次调用是否新创建了商店应用 */
  created: boolean;
};

/** 提交用 identity。短描述、商店横幅由后端生成，SDK 不接受也不上传 */
export type PlatformIdentitySubmission = {
  name: string;
  chineseAlias?: string;
  categoryId: number;
  iconAssetKey?: string;
  englishDescription: string;
  chineseDescription?: string;
  websiteUrl?: string;
  privacyUrl?: string;
  supportUrl?: string;
};

export type PlatformSubmissionResult = {
  appId: number | string;
  platformVersionId: number | string;
  platform: string;
  reviewStatus: string;
};

export type PlatformVersionReviewStatusItem = {
  platformVersionId: number | string;
  appId?: number | string | null;
  platform?: string | null;
  version?: string | null;
  reviewStatus: string;
  reviewNote?: string | null;
  updatedAt?: string | null;
};

export type PlatformSubmissionItem = {
  platform: string;
  version: string;
  releaseNotes?: string;
  supportedLanguages?: string;
  minSupportedOsVersion?: string;
  deployUrl?: string;
  screenshotAssetKeys?: string[];
  macInstallerAssetKey?: string;
  windowsInstallerAssetKey?: string;
  linuxArm64InstallerAssetKey?: string;
  linuxX64InstallerAssetKey?: string;
  iconAssetKey?: string;
  iconObjectKey?: string;
  identity?: PlatformIdentitySubmission;
};

export class AppsApi {
  constructor(private readonly http: HttpClient) {}

  /** 已启用分类（与网站开发者提交表单同源） */
  async listCategories(): Promise<StoreCategory[]> {
    return this.http.fetchApi<StoreCategory[]>("/categories");
  }

  async listApps(): Promise<AppSummary[]> {
    return this.http.fetchApi<AppSummary[]>("/dev/apps");
  }

  async findByBundleId(bundleId: string): Promise<AppSummary | null> {
    const apps = await this.listApps();
    return apps.find((a) => a.bundleId === bundleId) ?? null;
  }

  /** 按 Bundle ID 查询商店 appId；不存在时返回 null */
  async resolveAppIdByBundleId(bundleId: string): Promise<number | string | null> {
    const app = await this.findByBundleId(bundleId.trim());
    return app ? resolveAppId(app) : null;
  }

  /**
   * 按 Bundle ID 定位应用，不存在则创建。应在提交审核、配置 Web OAuth 等步骤之前单独调用。
   */
  async ensureApp(input: EnsureAppInput): Promise<EnsureAppResult> {
    const bundleId = input.bundleId.trim();
    if (!bundleId) {
      throw new Error("bundleId 不能为空");
    }
    let app = await this.findByBundleId(bundleId);
    let created = false;
    if (!app) {
      const alias = optionalText(input.chineseAlias);
      app = await this.createApp({
        appName: input.appName,
        bundleIdSuffix: input.bundleIdSuffix,
        ...(alias ? { chineseAlias: alias } : {}),
      });
      created = true;
    }
    return { appId: resolveAppId(app), bundleId, created };
  }

  async createApp(body: CreateAppBody): Promise<AppSummary> {
    const created = await this.http.fetchApi<AppSummary & { appId?: number | string }>(
      "/dev/apps",
      { method: "POST", body },
    );
    return { ...created, id: resolveAppId(created) };
  }

  async getApp(appId: number | string): Promise<Record<string, unknown>> {
    return this.http.fetchApi<Record<string, unknown>>(`/dev/apps/${appId}`);
  }

  /** 按 platformVersionId 批量查询审核状态（顺序与入参一致，单次最多 100 个）。 */
  async batchPlatformVersionReviewStatus(
    platformVersionIds: Array<number | string>,
  ): Promise<PlatformVersionReviewStatusItem[]> {
    const ids = platformVersionIds
      .map((id) => String(id).trim())
      .filter((id) => id.length > 0);
    if (ids.length === 0) {
      throw new Error("platformVersionIds 不能为空");
    }
    return this.http.fetchApi<PlatformVersionReviewStatusItem[]>(
      "/dev/apps/platform-versions/review-status",
      {
        method: "POST",
        body: { platformVersionIds: ids },
      },
    );
  }

  async cancelReview(appId: number | string): Promise<void> {
    await this.http.fetchApi<void>(`/dev/apps/${appId}/cancel-review`, { method: "POST", body: {} });
  }

  /** 仅撤销指定平台的待审核版本（platform 如 MAC / WINDOWS / LINUX / WEB）。 */
  async cancelPlatformReview(appId: number | string, platform: string): Promise<void> {
    const code = platform.trim().toUpperCase();
    if (!code) {
      throw new Error("platform 不能为空");
    }
    await this.http.fetchApi<void>(
      `/dev/apps/${appId}/platforms/${encodeURIComponent(code)}/cancel-review`,
      { method: "POST", body: {} },
    );
  }
}

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

/** 创建接口返回 appId，列表接口返回 id；雪花 ID 在 JSON 中为字符串 */
export function resolveAppId(app: { id?: number | string; appId?: number | string } | null | undefined): number | string {
  const raw = app?.id ?? app?.appId;
  if (raw == null || raw === "") {
    throw new Error("应用 ID 缺失");
  }
  const id = String(raw);
  if (id === "undefined" || id === "null") {
    throw new Error("应用 ID 缺失");
  }
  return id;
}