import type { HttpClient } from "../http/client.js";
import { parseSupportedLanguagesString } from "../preflight/supported-languages.js";
import type { PlatformIdentitySubmission, PlatformSubmissionItem, PlatformSubmissionResult } from "./apps.js";

/**
 * 商店平台版本提交（HTTP）。仅供 `StoreSubmission.submit` 在本地预审通过后调用，不对外暴露。
 */
export async function postPlatformVersionsAfterPreflight(
  http: HttpClient,
  appId: number | string,
  submissions: PlatformSubmissionItem[],
): Promise<PlatformSubmissionResult[]> {
  return http.fetchApi<PlatformSubmissionResult[]>(`/dev/apps/${appId}/platform-versions`, {
    method: "POST",
    body: { submissions: submissions.map(sanitizePlatformSubmission) },
  });
}

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function sanitizeIdentity(identity: PlatformIdentitySubmission): PlatformIdentitySubmission {
  const payload: PlatformIdentitySubmission = {
    name: identity.name,
    categoryId: identity.categoryId,
    englishDescription: identity.englishDescription,
  };
  const chineseAlias = optionalText(identity.chineseAlias);
  if (chineseAlias) payload.chineseAlias = chineseAlias;
  const chineseDescription = optionalText(identity.chineseDescription);
  if (chineseDescription) payload.chineseDescription = chineseDescription;
  const websiteUrl = optionalText(identity.websiteUrl);
  if (websiteUrl) payload.websiteUrl = websiteUrl;
  const privacyUrl = optionalText(identity.privacyUrl);
  if (privacyUrl) payload.privacyUrl = privacyUrl;
  const supportUrl = optionalText(identity.supportUrl);
  if (supportUrl) payload.supportUrl = supportUrl;
  const iconAssetKey = optionalText(identity.iconAssetKey);
  if (iconAssetKey) payload.iconAssetKey = iconAssetKey;
  return payload;
}

function sanitizePlatformSubmission(item: PlatformSubmissionItem): PlatformSubmissionItem {
  const payload: PlatformSubmissionItem = {
    platform: item.platform,
    version: item.version,
    screenshotAssetKeys: item.screenshotAssetKeys,
  };
  if (item.releaseNotes != null) payload.releaseNotes = item.releaseNotes;
  if (item.supportedLanguages != null) {
    const parsed = parseSupportedLanguagesString(item.supportedLanguages);
    if (!parsed.ok) {
      const detail =
        parsed.reason === "empty"
          ? "请选择支持语言"
          : `支持语言仅允许 English、中文，非法值: ${parsed.invalidTokens.join("、")}`;
      throw new Error(detail);
    }
    payload.supportedLanguages = parsed.serialized;
  }
  if (item.minSupportedOsVersion != null) payload.minSupportedOsVersion = item.minSupportedOsVersion;
  if (item.deployUrl != null) payload.deployUrl = item.deployUrl;
  if (item.macInstallerAssetKey != null) payload.macInstallerAssetKey = item.macInstallerAssetKey;
  if (item.windowsInstallerAssetKey != null) payload.windowsInstallerAssetKey = item.windowsInstallerAssetKey;
  if (item.linuxArm64InstallerAssetKey != null) payload.linuxArm64InstallerAssetKey = item.linuxArm64InstallerAssetKey;
  if (item.linuxX64InstallerAssetKey != null) payload.linuxX64InstallerAssetKey = item.linuxX64InstallerAssetKey;
  if (item.iconAssetKey != null) payload.iconAssetKey = item.iconAssetKey;
  if (item.iconObjectKey != null) payload.iconObjectKey = item.iconObjectKey;
  if (item.identity) payload.identity = sanitizeIdentity(item.identity);
  return payload;
}