import type { AppPreflightState } from "./index.js";
import { compareVersions, normalizeVersion } from "./version-compare.js";
import { normalizeSubmitVersion } from "./version-input.js";

/** 商店当前不可变字段（runPreflightForSubmission 从 GET /dev/apps/{id} 填充） */
export type PublishedIdentitySnapshot = {
  name: string;
  bundleId: string;
};

const NON_REUSABLE_VERSION_STATUSES = new Set(["PUBLISHED", "HIDDEN", "ADMIN_HIDDEN", "DELETED"]);

export type DevAppVersionRecord = {
  version?: string | null;
  platform?: string | null;
  reviewStatus?: string | null;
};

export type DeveloperAppDetailLike = {
  name?: string | null;
  appName?: string | null;
  /** 开发者详情：apps 表原始名称（不受待审核 identity 覆盖），用于非首版锁定比对 */
  listingAppName?: string | null;
  bundleId?: string | null;
  categoryId?: number | string | null;
  /** GET /dev/apps/{id} 返回分类中文名，无 categoryId */
  categoryName?: string | null;
  shortDescription?: string | null;
  englishDescription?: string | null;
  chineseAlias?: string | null;
  chineseDescription?: string | null;
  websiteUrl?: string | null;
  privacyUrl?: string | null;
  supportUrl?: string | null;
  iconAssetKey?: string | null;
  versions?: DevAppVersionRecord[] | null;
};

function normalizeVersionPlatformCode(platform?: string | null): string | undefined {
  const normalized = platform?.trim().toUpperCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized === "MACOS" || normalized === "DARWIN") {
    return "MAC";
  }
  if (normalized === "WIN") {
    return "WINDOWS";
  }
  return normalized;
}

export function filterVersionsByPlatform(
  versions: DevAppVersionRecord[] | undefined,
  platform: string,
): DevAppVersionRecord[] {
  if (!versions?.length) {
    return [];
  }
  const target = normalizeVersionPlatformCode(platform);
  if (!target) {
    return versions;
  }
  const matched = versions.filter(
    (item) => normalizeVersionPlatformCode(item.platform) === target,
  );
  return matched.length > 0 ? matched : versions.filter((item) => !normalizeVersionPlatformCode(item.platform));
}

function normalizeVersionKey(version: string): string {
  try {
    return normalizeSubmitVersion(version);
  } catch {
    return normalizeVersion(version);
  }
}

function collectLockedVersions(versions: DevAppVersionRecord[]): string[] {
  const locked = versions
    .map((item) => item.version?.trim() || "")
    .filter((version, index) => version && NON_REUSABLE_VERSION_STATUSES.has(versions[index]?.reviewStatus ?? ""))
    .map((version) => normalizeVersionKey(version));

  return [...new Set(locked)].sort((a, b) => compareVersions(a, b));
}

function optionalTrim(value?: string | null): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

/** 与 GET /dev/apps/{id} 对齐：非首版预检锁定应用名称与 Bundle ID */
export function buildPublishedIdentitySnapshot(
  detail: DeveloperAppDetailLike,
): PublishedIdentitySnapshot | undefined {
  const name =
    optionalTrim(detail.listingAppName) ?? optionalTrim(detail.name) ?? optionalTrim(detail.appName);
  const bundleId = optionalTrim(detail.bundleId);
  if (!name || !bundleId) {
    return undefined;
  }
  return { name, bundleId };
}

/** 与后端 hasPublishedIdentity(AppListing) 一致（详情接口无 categoryId 时用 categoryName） */
export function hasPublishedIdentityOnStore(detail: DeveloperAppDetailLike): boolean {
  const name = detail.name?.trim() || detail.appName?.trim();
  const hasCategory =
    (detail.categoryId != null && detail.categoryId !== "") || Boolean(detail.categoryName?.trim());
  const description = detail.shortDescription?.trim() || detail.englishDescription?.trim();
  return Boolean(name && hasCategory && description);
}

export function buildAppPreflightStateFromDeveloperApp(
  detail: DeveloperAppDetailLike,
  platforms: string[],
): AppPreflightState {
  const versions = detail.versions ?? [];
  const platformHasLockedVersion: Record<string, boolean> = {};
  const latestLockedVersionByPlatform: Record<string, string> = {};
  const nonReusableVersion: Record<string, Record<string, boolean>> = {};
  const pendingReviewVersionByPlatform: Record<string, string> = {};

  const platformCodes = [
    ...new Set(
      platforms
        .map((p) => normalizeVersionPlatformCode(p))
        .filter((p): p is string => Boolean(p)),
    ),
  ];

  for (const platform of platformCodes) {
    const scoped = filterVersionsByPlatform(versions, platform);
    const locked = collectLockedVersions(scoped);
    if (locked.length > 0) {
      platformHasLockedVersion[platform] = true;
      latestLockedVersionByPlatform[platform] = locked.at(-1)!;
    }

    const reusableMap: Record<string, boolean> = {};
    for (const record of scoped) {
      const version = record.version?.trim();
      const status = record.reviewStatus ?? "";
      if (!version) {
        continue;
      }
      if (NON_REUSABLE_VERSION_STATUSES.has(status)) {
        reusableMap[normalizeVersionKey(version)] = true;
        reusableMap[version] = true;
      }
      if (status === "PENDING_REVIEW" && !pendingReviewVersionByPlatform[platform]) {
        pendingReviewVersionByPlatform[platform] = normalizeVersionKey(version);
      }
    }
    if (Object.keys(reusableMap).length > 0) {
      nonReusableVersion[platform] = reusableMap;
    }
  }

  return {
    hasPublishedIdentity: hasPublishedIdentityOnStore(detail),
    hasIconOnStore: Boolean(detail.iconAssetKey?.trim()),
    platformHasLockedVersion,
    latestLockedVersionByPlatform,
    nonReusableVersion,
    pendingReviewVersionByPlatform,
  };
}