import type { AppsApi } from "../api/apps.js";
import type { DeveloperApi } from "../api/developer.js";
import {
  collectPreflightIssues,
  runPreflight,
  type LegacyPreflightFields,
  type PreflightInput,
} from "../preflight/index.js";
import {
  buildAppPreflightStateFromDeveloperApp,
  buildPublishedIdentitySnapshot,
  hasPublishedIdentityOnStore,
  type DeveloperAppDetailLike,
} from "../preflight/app-state.js";

function uniquePlatforms(submissions: Array<{ platform?: string }> | undefined): string[] {
  const set = new Set<string>();
  for (const item of submissions ?? []) {
    const platform = item.platform?.trim();
    if (platform) {
      set.add(platform);
    }
  }
  return [...set];
}

async function loadActiveMinOsVersions(
  developer: DeveloperApi,
  platforms: string[],
): Promise<Record<string, string[]>> {
  const result: Record<string, string[]> = {};
  for (const platform of platforms) {
    const upper = platform.toUpperCase();
    if (upper === "WEB") {
      continue;
    }
    const apiPlatform = upper === "MACOS" || upper === "MAC" ? "MAC" : upper;
    try {
      const rows = await developer.listAgentOsVersions(apiPlatform);
      const versions = rows.map((row) => row.version.trim()).filter(Boolean);
      if (versions.length > 0) {
        result[platform] = versions;
        result[apiPlatform] = versions;
      }
    } catch {
      // 预检在无白名单时仍校验非空；不阻断因元数据接口失败
    }
  }
  return result;
}

/**
 * 提交审核前：拉取应用各平台版本与商店 identity 状态，合并到预检输入（版本号、更新说明等规则）。
 */
export async function enrichPreflightFromDeveloperApp(
  deps: { apps: AppsApi; developer: DeveloperApi },
  raw: PreflightInput & LegacyPreflightFields,
  appId: number | string | null | undefined,
): Promise<PreflightInput & LegacyPreflightFields> {
  const submissions = raw.submissions ?? [];
  const platforms = uniquePlatforms(submissions);

  const activeMinOsVersions =
    raw.activeMinOsVersions ?? (await loadActiveMinOsVersions(deps.developer, platforms));

  if (appId == null) {
    return {
      ...raw,
      activeMinOsVersions,
      isFirstRelease: raw.isFirstRelease ?? true,
    };
  }

  const detail = (await deps.apps.getApp(appId)) as DeveloperAppDetailLike;
  const appState = buildAppPreflightStateFromDeveloperApp(detail, platforms);

  let publishedIdentity = raw.appState?.publishedIdentity;
  if (publishedIdentity == null && hasPublishedIdentityOnStore(detail)) {
    publishedIdentity = buildPublishedIdentitySnapshot(detail) ?? undefined;
  }

  const mergedAppState = {
    ...appState,
    ...raw.appState,
    hasIconOnStore: raw.appState?.hasIconOnStore ?? appState.hasIconOnStore,
    hasPublishedIdentity: raw.appState?.hasPublishedIdentity ?? appState.hasPublishedIdentity,
    publishedIdentity,
    platformHasLockedVersion: {
      ...appState.platformHasLockedVersion,
      ...raw.appState?.platformHasLockedVersion,
    },
    latestLockedVersionByPlatform: {
      ...appState.latestLockedVersionByPlatform,
      ...raw.appState?.latestLockedVersionByPlatform,
    },
    nonReusableVersion: {
      ...appState.nonReusableVersion,
      ...raw.appState?.nonReusableVersion,
    },
    pendingReviewVersionByPlatform: {
      ...appState.pendingReviewVersionByPlatform,
      ...raw.appState?.pendingReviewVersionByPlatform,
    },
  };

  const isFirstRelease =
    raw.isFirstRelease ?? !(mergedAppState.hasPublishedIdentity ?? false);

  return {
    ...raw,
    appState: mergedAppState,
    activeMinOsVersions,
    isFirstRelease,
  };
}

export async function collectPreflightIssuesForSubmission(
  deps: { apps: AppsApi; developer: DeveloperApi },
  raw: PreflightInput & LegacyPreflightFields,
  appId: number | string | null | undefined,
) {
  const enriched = await enrichPreflightFromDeveloperApp(deps, raw, appId);
  return collectPreflightIssues(enriched);
}

export async function runPreflightForSubmission(
  deps: { apps: AppsApi; developer: DeveloperApi },
  raw: PreflightInput & LegacyPreflightFields,
  appId: number | string | null | undefined,
): Promise<void> {
  const enriched = await enrichPreflightFromDeveloperApp(deps, raw, appId);
  await runPreflight(enriched);
}