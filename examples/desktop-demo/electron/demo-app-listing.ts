import { buildAppPreflightStateFromDeveloperApp } from "agentos-plus-sdk-ts/publish/store";
import type { DemoPlatformCode } from "./demo-publish.js";

export type DemoScreenshotRef = {
  assetKey: string;
};

export type DemoPlatformDraft = {
  supportedLanguages?: string;
  deployUrl?: string;
  minSupportedOsVersion?: string;
  screenshots: DemoScreenshotRef[];
};

export type DemoAppIdentityDraft = {
  appName?: string;
  chineseAlias?: string;
  categoryId?: number;
  englishDescription?: string;
  chineseDescription?: string;
  websiteUrl?: string;
  privacyUrl?: string;
  supportContact?: string;
  iconAssetKey?: string;
};

export function normalizeListingPlatform(raw: unknown): DemoPlatformCode | null {
  const p = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (p === "MAC" || p === "MACOS" || p === "DARWIN") return "MAC";
  if (p === "WIN" || p === "WINDOWS") return "WINDOWS";
  if (p === "WEB") return "WEB";
  if (p === "LINUX" || p === "AGENTOS") return "LINUX";
  return null;
}

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const n = Number(value);
      if (Number.isFinite(n)) {
        return n;
      }
    }
  }
  return undefined;
}

function pickStringList(record: Record<string, unknown>, keys: string[]): string[] {
  for (const key of keys) {
    const value = record[key];
    if (!Array.isArray(value)) {
      continue;
    }
    const list = value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
    if (list.length > 0) {
      return list;
    }
  }
  return [];
}

/** 与 Web `latestRestorableVersionsByPlatform` 一致：每平台取 versions 中第一条非 DELETED */
export function latestVersionForPlatform(
  detail: Record<string, unknown>,
  platform: DemoPlatformCode,
): Record<string, unknown> | null {
  const versions = Array.isArray(detail.versions) ? detail.versions : [];
  for (const item of versions) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (normalizeListingPlatform(record.platform) !== platform) {
      continue;
    }
    const status = String(record.reviewStatus ?? record.review_status ?? "").toUpperCase();
    if (status === "DELETED") {
      continue;
    }
    return record;
  }
  return null;
}

export type DemoPendingReviewTarget = {
  appId: number | string;
  platform: DemoPlatformCode;
  version?: string;
  platformVersionId: number | string;
};

/** 从应用详情中取出各平台处于 PENDING_REVIEW 的版本（每平台至多一条） */
export function pendingReviewTargetsFromAppDetail(
  appId: number | string,
  detail: Record<string, unknown>,
): DemoPendingReviewTarget[] {
  const versions = Array.isArray(detail.versions) ? detail.versions : [];
  const byPlatform = new Map<DemoPlatformCode, DemoPendingReviewTarget>();
  for (const item of versions) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    const platform = normalizeListingPlatform(record.platform);
    if (!platform || byPlatform.has(platform)) {
      continue;
    }
    const status = String(record.reviewStatus ?? record.review_status ?? "").toUpperCase();
    const id = record.id ?? record.platformVersionId;
    if (status !== "PENDING_REVIEW" || id == null || id === "") {
      continue;
    }
    byPlatform.set(platform, {
      appId,
      platform,
      version: pickString(record, ["version"]),
      platformVersionId: id as number | string,
    });
  }
  return [...byPlatform.values()];
}

export function identityDraftFromAppDetail(detail: Record<string, unknown>): DemoAppIdentityDraft {
  const listingName = pickString(detail, ["listingAppName", "listing_app_name"]);
  const displayName = pickString(detail, ["name"]);
  return {
    appName: listingName ?? displayName,
    chineseAlias: pickString(detail, ["chineseAlias", "chinese_alias"]),
    categoryId: pickNumber(detail, ["categoryId", "category_id"]),
    englishDescription: pickString(detail, ["englishDescription", "english_description"]),
    chineseDescription: pickString(detail, ["chineseDescription", "chinese_description"]),
    websiteUrl: pickString(detail, ["websiteUrl", "website_url"]),
    privacyUrl: pickString(detail, ["privacyUrl", "privacy_url"]),
    supportContact: pickString(detail, ["supportUrl", "support_url", "supportContact", "support_contact"]),
    iconAssetKey: pickString(detail, ["iconAssetKey", "icon_asset_key"]),
  };
}

/** GET /dev/apps/{id} 中 `platforms[]` 里对应平台的汇总项 */
export function platformSummaryForPlatform(
  detail: Record<string, unknown>,
  platform: DemoPlatformCode,
): Record<string, unknown> | null {
  const platforms = Array.isArray(detail.platforms) ? detail.platforms : [];
  for (const item of platforms) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (normalizeListingPlatform(record.platform) === platform) {
      return record;
    }
  }
  return null;
}

/**
 * 与 Web 一致按平台读取截图：优先取该平台最新非 DELETED 版本的 screenshotAssetKeys，
 * 再回退到 `platforms[]` 中该平台汇总项；不读应用级截图（previewAssetKeys）。
 */
export function platformScreenshotsFromDetail(
  detail: Record<string, unknown>,
  platform: DemoPlatformCode,
): DemoScreenshotRef[] {
  const keys = ["screenshotAssetKeys", "screenshot_asset_keys"];
  const version = latestVersionForPlatform(detail, platform);
  const fromVersion = version ? pickStringList(version, keys) : [];
  if (fromVersion.length > 0) {
    return fromVersion.map((assetKey) => ({ assetKey }));
  }
  const summary = platformSummaryForPlatform(detail, platform);
  const fromSummary = summary ? pickStringList(summary, keys) : [];
  return fromSummary.map((assetKey) => ({ assetKey }));
}

export function platformDraftFromDetail(
  detail: Record<string, unknown>,
  platform: DemoPlatformCode,
): DemoPlatformDraft {
  const version = latestVersionForPlatform(detail, platform);
  const screenshots = platformScreenshotsFromDetail(detail, platform);
  if (!version) {
    return { screenshots };
  }
  return {
    supportedLanguages: pickString(version, ["supportedLanguages", "supported_languages"]),
    deployUrl: pickString(version, ["deployUrl", "deploy_url"]),
    minSupportedOsVersion: pickString(version, ["minSupportedOsVersion", "min_supported_os_version"]),
    screenshots,
  };
}
/** 当前平台的默认发布版本：首次发布为 1.0.0，已有锁定版本时递增修订号 */
export function suggestedVersionFromDetail(
  detail: Record<string, unknown>,
  platform: DemoPlatformCode,
): string {
  const state = buildAppPreflightStateFromDeveloperApp(
    detail as Parameters<typeof buildAppPreflightStateFromDeveloperApp>[0],
    [platform],
  );
  const pending = state.pendingReviewVersionByPlatform?.[platform];
  if (pending) {
    return pending;
  }
  const latest = state.latestLockedVersionByPlatform?.[platform];
  if (!latest) {
    return "1.0.0";
  }
  const [major, minor, patch = "0"] = latest.split(".");
  const nextPatch = String(BigInt(patch) + 1n);
  // 第三段按小数位比较，递增导致位数增加时（例如 1.0.9 -> 1.0.10）改为递增第二段
  if (nextPatch.length === patch.length) {
    return `${major}.${minor}.${nextPatch}`;
  }
  return `${major}.${BigInt(minor ?? "0") + 1n}.0`;
}
