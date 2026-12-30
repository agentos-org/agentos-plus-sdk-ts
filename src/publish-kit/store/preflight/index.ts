import { access, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { PreflightCollector, PreflightFailedError, type PreflightIssue } from "./collector.js";
import { PublishApiErrorCodes } from "./codes.js";
import { inspectInstallerArtifact } from "./installer-local.js";
import { parseSupportedLanguagesString } from "./supported-languages.js";
import {
  normalizeSubmitVersion,
  submitVersionEquals,
  validateSubmitVersionFormat,
} from "./version-input.js";
import { compareVersions } from "./version-compare.js";
import type { PublishedIdentitySnapshot } from "./app-state.js";
import { appNamesEqualForLock } from "./identity-compare.js";
import { validateOptionalIdentityHttpUrl } from "./identity-url.js";
import { classifyPublishAssetRef, normalizeReusedObjectKey } from "../assets/publish-asset-ref.js";

const SCREENSHOT_MAX = 5 * 1024 * 1024;
/** 每个平台版本最多截图张数（含复用的商店截图） */
export const SCREENSHOT_MAX_COUNT = 5;
const APP_NAME_MAX = 30;
const CHINESE_ALIAS_MAX = 30;
const DEPLOY_URL_MAX = 2048;
const BUNDLE_SUFFIX_RE = /^[a-z][A-Za-z0-9]*$/;

export type PlatformPreflight = {
  platform: string;
  version: string;
  releaseNotes?: string;
  supportedLanguages?: string;
  minSupportedOsVersion?: string;
  deployUrl?: string;
  installerPath?: string;
  /** LINUX 槽位：arm64 / x64 */
  linuxSlot?: "arm64" | "x64";
  /** LINUX 第二架构安装包路径（与 installerPath 互补，支持 arm64+x64 同时上传） */
  linuxSecondaryInstallerPath?: string;
  /** LINUX 第二架构槽位（与 linuxSlot 互补） */
  linuxSecondarySlot?: "arm64" | "x64";
  /**
   * 该平台自己的截图（本地路径或 store-object-key: 复用引用，复用也计入数量）。
   * 未提供时回退到 PreflightInput.screenshotPaths。每个平台 1–5 张。
   */
  screenshotPaths?: string[];
};

export type IdentityPreflight = {
  name?: string;
  chineseAlias?: string;
  categoryId?: number | null;
  englishDescription?: string;
  chineseDescription?: string;
  websiteUrl?: string;
  privacyUrl?: string;
  /** 支持网站或联系方式（可填网站或文本，留空亦可；线名字段为 supportUrl） */
  supportContact?: string;
  iconPath?: string;
  /** 商店上是否已有图标（对应 app.iconAssetKey） */
  hasIconOnStore?: boolean;
};

/** 可选：来自 GET /dev/apps/{id} 的发布状态，用于版本号规则 */
export type AppPreflightState = {
  hasPublishedIdentity?: boolean;
  /** 非首版预检：应用名称、Bundle ID 须与商店一致 */
  publishedIdentity?: PublishedIdentitySnapshot;
  hasIconOnStore?: boolean;
  /** 各平台是否已有锁定版本（需 releaseNotes） */
  platformHasLockedVersion?: Record<string, boolean>;
  /** 各平台当前最高锁定版本号 */
  latestLockedVersionByPlatform?: Record<string, string>;
  /** 平台 → 版本号 → 是否不可复用 */
  nonReusableVersion?: Record<string, Record<string, boolean>>;
  /** 各平台待审核版本号（允许同号覆盖提交） */
  pendingReviewVersionByPlatform?: Record<string, string>;
};

export type PreflightInput = {
  bundleId?: string;
  bundleIdPrefix?: string;
  bundleIdSuffix?: string;
  /** 创建新应用时是否已占用 */
  bundleIdTaken?: boolean;
  /** 各平台共用的默认截图；平台项自带 screenshotPaths 时以平台项为准 */
  screenshotPaths?: string[];
  identity?: IdentityPreflight;
  submissions?: PlatformPreflight[];
  appState?: AppPreflightState;
  /** 首版须完整 identity（无 appState 时用此字段） */
  isFirstRelease?: boolean;
  /** 已知最低 AgentOS 版本白名单（对应后端 ensureActiveVersion）；未列出则仅校验非空 */
  activeMinOsVersions?: Record<string, string[]>;
};

/** @deprecated 兼容旧字段，内部会并入 identity / submissions */
export type LegacyPreflightFields = {
  appName?: string;
  version?: string;
  supportedLanguages?: string;
  releaseNotes?: string;
  iconPath?: string;
  category?: string;
  enDescription?: string;
  minSupportedOsVersion?: string;
  agtBundleId?: string;
  installerPath?: string;
  platform?: string;
};

export type PreflightResult = {
  ok: boolean;
  issues: PreflightIssue[];
};

function platformNeedsMinOs(platform: string): boolean {
  const p = platform.toUpperCase();
  return p === "MAC" || p === "MACOS" || p === "WINDOWS" || p === "LINUX" || p === "AGENTOS";
}

function platformNeedsInstaller(platform: string): boolean {
  return platformNeedsMinOs(platform);
}

function platformNeedsDeployUrl(platform: string): boolean {
  return platform.toUpperCase() === "WEB";
}

function normalizeSubmissions(input: PreflightInput & LegacyPreflightFields): PlatformPreflight[] {
  if (input.submissions && input.submissions.length > 0) {
    return input.submissions;
  }
  if (input.platform && input.version) {
    return [
      {
        platform: input.platform,
        version: input.version,
        releaseNotes: input.releaseNotes,
        supportedLanguages: input.supportedLanguages,
        minSupportedOsVersion: input.minSupportedOsVersion,
        installerPath: input.installerPath,
      },
    ];
  }
  return [];
}

function normalizeIdentity(input: PreflightInput & LegacyPreflightFields): IdentityPreflight | undefined {
  if (input.identity) {
    return input.identity;
  }
  if (
    input.appName ||
    input.iconPath ||
    input.category ||
    input.enDescription ||
    input.isFirstRelease
  ) {
    return {
      name: input.appName,
      categoryId: input.category ? 1 : null,
      englishDescription: input.enDescription,
      iconPath: input.iconPath,
      hasIconOnStore: input.appState?.hasIconOnStore,
    };
  }
  return undefined;
}

/** 平台自带截图优先，否则使用共用默认截图 */
export function effectiveScreenshotPaths(
  input: Pick<PreflightInput, "screenshotPaths">,
  item: Pick<PlatformPreflight, "screenshotPaths">,
): string[] {
  return item.screenshotPaths ?? input.screenshotPaths ?? [];
}

export async function collectPreflightIssues(
  raw: PreflightInput & LegacyPreflightFields,
): Promise<PreflightIssue[]> {
  const input: PreflightInput & LegacyPreflightFields = raw;
  const collector = new PreflightCollector();
  const submissions = normalizeSubmissions(input);
  const identity = normalizeIdentity(input);

  validateBundleId(collector, input);
  validateSubmissionsPresence(collector, submissions);

  const seenPlatforms = new Set<string>();
  for (const item of submissions) {
    const platform = item.platform.trim();
    if (!platform) {
      collector.add("请至少提交一个平台", PublishApiErrorCodes.VALIDATION_FAILED, { field: "platform" });
      continue;
    }
    if (seenPlatforms.has(platform.toUpperCase())) {
      collector.add("同一提交中不能重复提交同一平台", PublishApiErrorCodes.VALIDATION_FAILED, {
        platform,
      });
    }
    seenPlatforms.add(platform.toUpperCase());

    await validatePlatformSubmission(collector, input, identity, item);
    await validateScreenshots(collector, effectiveScreenshotPaths(input, item), platform);
  }

  if (submissions.length === 0) {
    await validateScreenshots(collector, input.screenshotPaths ?? []);
  }

  return collector.issues;
}

export async function runPreflight(raw: PreflightInput & LegacyPreflightFields): Promise<void> {
  const issues = await collectPreflightIssues(raw);
  if (issues.length > 0) {
    throw new PreflightFailedError(issues);
  }
}

export { PreflightFailedError, type PreflightIssue } from "./collector.js";
export { PublishApiErrorCodes } from "./codes.js";
export { InstallerValidationErrorCode } from "./installer-validation-codes.js";
export { localizeInstallerValidationErrorCode } from "./installer-validation-messages.js";
export { inspectAgtManifestRecord } from "./installer-local.js";
export {
  collectAgtManifestPreflightCodes,
  collectAgtManifestPreflightCodesFromJson,
} from "./agt-manifest-preflight.js";
export {
  SUPPORTED_LANGUAGE_VALUES,
  canonicalizeSupportedLanguageToken,
  parseSupportedLanguagesString,
  serializeSupportedLanguages,
  type SupportedLanguageValue,
  type ParsedSupportedLanguages,
} from "./supported-languages.js";
export {
  buildAppPreflightStateFromDeveloperApp,
  hasPublishedIdentityOnStore,
  buildPublishedIdentitySnapshot,
  filterVersionsByPlatform,
  type PublishedIdentitySnapshot,
  type DeveloperAppDetailLike,
  type DevAppVersionRecord,
} from "./app-state.js";
export {
  validateSubmitVersionFormat,
  normalizeSubmitVersion,
  submitVersionEquals,
  isSubmitVersionGreaterThan,
} from "./version-input.js";
export {
  IDENTITY_URL_MAX_LENGTH,
  isValidHttpUrl,
  validateOptionalIdentityHttpUrl,
  type OptionalIdentityHttpUrlIssue,
} from "./identity-url.js";

function validateBundleId(collector: PreflightCollector, input: PreflightInput): void {
  const suffix = input.bundleIdSuffix?.trim();
  if (suffix) {
    if (!BUNDLE_SUFFIX_RE.test(suffix)) {
      collector.add("Bundle ID 后缀格式不正确", PublishApiErrorCodes.BUNDLE_ID_INVALID, {
        field: "bundleIdSuffix",
      });
    }
    const prefix = input.bundleIdPrefix?.trim();
    if (prefix) {
      const full = `${prefix}.${suffix}`;
      if (full.length > 255) {
        collector.add("Bundle ID 不能超过 255 个字符", PublishApiErrorCodes.BUNDLE_ID_INVALID, {
          field: "bundleId",
        });
      }
      if (input.bundleId && input.bundleId !== full) {
        collector.add("Bundle ID 与前缀/后缀不一致", PublishApiErrorCodes.BUNDLE_ID_INVALID, {
          field: "bundleId",
        });
      }
    }
  }
  if (input.bundleIdTaken) {
    collector.add("Bundle ID 已存在，请使用其他 Bundle ID", PublishApiErrorCodes.BUNDLE_ID_CONFLICT, {
      field: "bundleId",
    });
  }

  const isFirst = input.isFirstRelease ?? !(input.appState?.hasPublishedIdentity ?? false);
  const publishedBundleId = input.appState?.publishedIdentity?.bundleId;
  if (!isFirst && publishedBundleId) {
    const submitted = input.bundleId?.trim();
    if (submitted && !sameOptionalText(submitted, publishedBundleId)) {
      collector.add("应用已发布，不能修改 Bundle ID", PublishApiErrorCodes.VALIDATION_FAILED, {
        field: "bundleId",
      });
    }
    const prefix = input.bundleIdPrefix?.trim();
    const suffix = input.bundleIdSuffix?.trim();
    if (prefix && suffix) {
      const composed = `${prefix}.${suffix}`;
      if (!sameOptionalText(composed, publishedBundleId)) {
        collector.add("应用已发布，不能修改 Bundle ID", PublishApiErrorCodes.VALIDATION_FAILED, {
          field: "bundleId",
        });
      }
    }
  }
}

function validateSubmissionsPresence(collector: PreflightCollector, submissions: PlatformPreflight[]): void {
  if (submissions.length === 0) {
    collector.add("请至少提交一个平台", PublishApiErrorCodes.VALIDATION_FAILED, { field: "submissions" });
  }
}

async function validateScreenshots(
  collector: PreflightCollector,
  paths: string[],
  platform?: string,
): Promise<void> {
  const meta = { platform, field: "screenshots" };
  if (paths.length < 1) {
    collector.add("请至少上传一张应用截图", PublishApiErrorCodes.VALIDATION_FAILED, meta);
    return;
  }
  // 复用商店 objectKey 的截图同样计入数量
  if (paths.length > SCREENSHOT_MAX_COUNT) {
    collector.add(
      `每个平台最多上传 ${SCREENSHOT_MAX_COUNT} 张应用截图（含复用的商店截图），当前 ${paths.length} 张`,
      PublishApiErrorCodes.VALIDATION_FAILED,
      meta,
    );
  }
  for (const shot of paths) {
    let ref;
    try {
      ref = await classifyPublishAssetRef(shot);
    } catch {
      collector.add(`截图引用无效: ${shot}`, PublishApiErrorCodes.VALIDATION_FAILED, meta);
      continue;
    }
    if (ref.kind === "reuse") {
      if (!ref.objectKey) {
        collector.add(`截图 objectKey 无效: ${shot}`, PublishApiErrorCodes.VALIDATION_FAILED, meta);
      }
      continue;
    }
    try {
      await access(ref.path, fsConstants.R_OK);
      const size = (await stat(ref.path)).size;
      if (size > SCREENSHOT_MAX) {
        collector.add(`应用截图大小不能超过 5MB: ${shot}`, PublishApiErrorCodes.SCREENSHOT_SIZE_EXCEEDED, meta);
      }
    } catch {
      collector.add(`截图文件不可读: ${shot}`, PublishApiErrorCodes.VALIDATION_FAILED, meta);
    }
  }
}

async function validatePlatformSubmission(
  collector: PreflightCollector,
  input: PreflightInput & LegacyPreflightFields,
  identity: IdentityPreflight | undefined,
  item: PlatformPreflight,
): Promise<void> {
  const platform = item.platform;
  const appState = input.appState;

  const languages = parseSupportedLanguagesString(item.supportedLanguages);
  if (!languages.ok) {
    if (languages.reason === "empty") {
      collector.add("请选择支持语言", PublishApiErrorCodes.VALIDATION_FAILED, {
        platform,
        field: "supportedLanguages",
      });
    } else {
      const invalid = languages.invalidTokens.join("、");
      collector.add(`支持语言仅允许 English、中文，非法值: ${invalid}`, PublishApiErrorCodes.VALIDATION_FAILED, {
        platform,
        field: "supportedLanguages",
      });
    }
  }

  const isFirst = input.isFirstRelease ?? !(appState?.hasPublishedIdentity ?? false);
  const hasLocked =
    appState?.platformHasLockedVersion?.[platform] ??
    appState?.platformHasLockedVersion?.[platform.toUpperCase()] ??
    Boolean(
      appState?.latestLockedVersionByPlatform?.[platform] ??
        appState?.latestLockedVersionByPlatform?.[platform.toUpperCase()],
    );
  // 与后端 ensureReleaseNotes / 前端 hasLockedAppVersion 一致：仅看该平台是否已有锁定版本
  if (hasLocked && !item.releaseNotes?.trim()) {
    collector.add("提交新版本时请填写更新说明", PublishApiErrorCodes.VALIDATION_FAILED, {
      platform,
      field: "releaseNotes",
    });
  }

  if (platformNeedsMinOs(platform)) {
    if (!item.minSupportedOsVersion?.trim()) {
      collector.add("请选择最低支持 AgentOS 版本", PublishApiErrorCodes.VALIDATION_FAILED, {
        platform,
        field: "minSupportedOsVersion",
      });
    } else {
      const allowed = input.activeMinOsVersions?.[platform] ?? input.activeMinOsVersions?.[platform.toUpperCase()];
      const trimmed = item.minSupportedOsVersion.trim();
      if (allowed && allowed.length > 0 && !allowed.includes(trimmed)) {
        collector.add("所选 AgentOS 版本不可用", PublishApiErrorCodes.VALIDATION_FAILED, {
          platform,
          field: "minSupportedOsVersion",
        });
      }
    }
  }

  if (platformNeedsDeployUrl(platform)) {
    if (!item.deployUrl?.trim()) {
      collector.add("请填写 Web 部署地址", PublishApiErrorCodes.VALIDATION_FAILED, {
        platform,
        field: "deployUrl",
      });
    } else if (item.deployUrl.trim().length > DEPLOY_URL_MAX) {
      collector.add("Web 部署地址不能超过 2048 个字符", PublishApiErrorCodes.VALIDATION_FAILED, {
        platform,
        field: "deployUrl",
      });
    }
  }

  if (platformNeedsInstaller(platform)) {
    const p = platform.toUpperCase();
    if (p === "LINUX" || p === "AGENTOS") {
      const primaryPath = item.installerPath?.trim() ?? "";
      const secondaryPath = item.linuxSecondaryInstallerPath?.trim() ?? "";
      if (!primaryPath && !secondaryPath) {
        collector.add("请至少上传一个 AgentOS 架构安装包（arm64 或 x64）", PublishApiErrorCodes.VALIDATION_FAILED, {
          platform,
          field: "installer",
        });
      } else {
        let primaryArch: "arm64" | "x64" | undefined;
        if (primaryPath) {
          try {
            await access(primaryPath, fsConstants.R_OK);
          } catch {
            collector.add(`安装包不可读: ${primaryPath}`, PublishApiErrorCodes.VALIDATION_FAILED, {
              platform,
              field: "installer",
            });
          }
          primaryArch =
            item.linuxSlot ??
            (primaryPath.toLowerCase().includes("arm64")
              ? "arm64"
              : primaryPath.toLowerCase().includes("x64")
                ? "x64"
                : undefined);
          await inspectInstallerArtifact(collector, platform, primaryPath, input.bundleId, primaryArch);
        }
        if (secondaryPath) {
          try {
            await access(secondaryPath, fsConstants.R_OK);
          } catch {
            collector.add(`第二架构安装包不可读: ${secondaryPath}`, PublishApiErrorCodes.VALIDATION_FAILED, {
              platform,
              field: "installer",
            });
          }
          const secondaryArch =
            item.linuxSecondarySlot ??
            (secondaryPath.toLowerCase().includes("arm64")
              ? "arm64"
              : secondaryPath.toLowerCase().includes("x64")
                ? "x64"
                : undefined);
          if (primaryPath && secondaryArch && primaryArch && secondaryArch === primaryArch) {
            collector.add("AgentOS 两个架构安装包槽位不能相同（arm64 与 x64 需互补）", PublishApiErrorCodes.VALIDATION_FAILED, {
              platform,
              field: "installer",
            });
          }
          await inspectInstallerArtifact(collector, platform, secondaryPath, input.bundleId, secondaryArch);
        }
      }
    } else if (!item.installerPath?.trim()) {
      collector.add("请上传安装包", PublishApiErrorCodes.VALIDATION_FAILED, { platform, field: "installer" });
    } else {
      if (item.installerPath) {
        try {
          await access(item.installerPath, fsConstants.R_OK);
        } catch {
          collector.add(`安装包不可读: ${item.installerPath}`, PublishApiErrorCodes.VALIDATION_FAILED, {
            platform,
            field: "installer",
          });
        }
      }
      const arch =
        item.linuxSlot ??
        (item.installerPath?.toLowerCase().includes("arm64")
          ? "arm64"
          : item.installerPath?.toLowerCase().includes("x64")
            ? "x64"
            : undefined);
      await inspectInstallerArtifact(collector, platform, item.installerPath, input.bundleId, arch);
    }
  }

  validateVersionRules(collector, platform, item.version, appState);

  if (isFirst || identity) {
    await validateIdentity(collector, platform, identity, input, appState, isFirst);
  }
}

function validateVersionRules(
  collector: PreflightCollector,
  platform: string,
  version: string,
  appState?: AppPreflightState,
): void {
  const trimmed = version?.trim() ?? "";
  const formatError = validateSubmitVersionFormat(trimmed);
  if (formatError) {
    collector.add(formatError, PublishApiErrorCodes.VALIDATION_FAILED, { platform, field: "version" });
    return;
  }

  let normalized: string;
  try {
    normalized = normalizeSubmitVersion(trimmed);
  } catch (error) {
    collector.add(error instanceof Error ? error.message : "请输入版本号", PublishApiErrorCodes.VALIDATION_FAILED, {
      platform,
      field: "version",
    });
    return;
  }

  const pending =
    appState?.pendingReviewVersionByPlatform?.[platform] ??
    appState?.pendingReviewVersionByPlatform?.[platform.toUpperCase()];
  if (pending && submitVersionEquals(trimmed, pending)) {
    return;
  }

  const nonReusable = appState?.nonReusableVersion?.[platform] ?? appState?.nonReusableVersion?.[platform.toUpperCase()];
  if (nonReusable?.[normalized] || nonReusable?.[trimmed]) {
    collector.add(`版本号 ${trimmed} 已使用，不可重复使用`, PublishApiErrorCodes.VERSION_ALREADY_USED, {
      platform,
      field: "version",
    });
    return;
  }

  const latest =
    appState?.latestLockedVersionByPlatform?.[platform] ??
    appState?.latestLockedVersionByPlatform?.[platform.toUpperCase()];
  if (latest && compareVersions(normalized, latest) <= 0) {
    collector.add(`新版本号必须大于上一版本 ${latest}`, PublishApiErrorCodes.VERSION_TOO_LOW, {
      platform,
      field: "version",
    });
  }
}

async function validateIdentity(
  collector: PreflightCollector,
  platform: string,
  identity: IdentityPreflight | undefined,
  input: PreflightInput & LegacyPreflightFields,
  appState: AppPreflightState | undefined,
  isFirst: boolean,
): Promise<void> {
  const name = identity?.name?.trim() ?? input.appName?.trim() ?? "";
  if (!name) {
    collector.add("请输入应用名称", PublishApiErrorCodes.VALIDATION_FAILED, { platform, field: "appName" });
  } else if (name.length > APP_NAME_MAX) {
    collector.add("应用名称最多显示 30 个字符", PublishApiErrorCodes.VALIDATION_FAILED, {
      platform,
      field: "appName",
    });
  }

  const chineseAlias = identity?.chineseAlias?.trim() ?? "";
  if (chineseAlias.length > CHINESE_ALIAS_MAX) {
    collector.add("中文别名最多显示 30 个字符", PublishApiErrorCodes.VALIDATION_FAILED, {
      platform,
      field: "chineseAlias",
    });
  }

  const identityIncomplete = isFirst || !(appState?.hasPublishedIdentity ?? false);

  if (identityIncomplete) {
    const hasCategory = identity?.categoryId != null || Boolean(input.category?.trim());
    if (!hasCategory) {
      collector.add("请选择应用分类", PublishApiErrorCodes.VALIDATION_FAILED, { platform, field: "category" });
    }

    const enDesc = identity?.englishDescription?.trim() ?? input.enDescription?.trim() ?? "";
    if (!enDesc) {
      collector.add("请输入英文描述", PublishApiErrorCodes.VALIDATION_FAILED, { platform, field: "englishDescription" });
    }

    const hasIcon = await identityHasIcon(identity, input, appState);
    if (!hasIcon) {
      collector.add("请上传应用图标", PublishApiErrorCodes.VALIDATION_FAILED, { platform, field: "icon" });
    }
  }

  validateIdentityOptionalHttpUrls(collector, platform, identity);

  const published = appState?.publishedIdentity;
  if (!isFirst && published) {
    validatePublishedIdentityLocks(collector, platform, identity, input, published);
  }
}

async function identityHasIcon(
  identity: IdentityPreflight | undefined,
  input: PreflightInput & LegacyPreflightFields,
  appState: AppPreflightState | undefined,
): Promise<boolean> {
  if (identity?.hasIconOnStore || appState?.hasIconOnStore) {
    return true;
  }
  const iconRef = identity?.iconPath?.trim() || input.iconPath?.trim();
  if (!iconRef) {
    return false;
  }
  try {
    const ref = await classifyPublishAssetRef(iconRef);
    if (ref.kind === "reuse") {
      return Boolean(normalizeReusedObjectKey(ref.objectKey));
    }
    await access(ref.path, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

const IDENTITY_HTTP_URL_FIELD_LABELS: Record<string, string> = {
  websiteUrl: "官网 URL",
  privacyUrl: "隐私政策 URL",
};

function validateIdentityOptionalHttpUrls(
  collector: PreflightCollector,
  platform: string,
  identity: IdentityPreflight | undefined,
): void {
  if (!identity) {
    return;
  }
  const fields: Array<{ value: string | undefined; field: string }> = [
    { value: identity.websiteUrl, field: "websiteUrl" },
    { value: identity.privacyUrl, field: "privacyUrl" },
  ];
  for (const { value, field } of fields) {
    const result = validateOptionalIdentityHttpUrl(value);
    if (!result.ok) {
      const label = IDENTITY_HTTP_URL_FIELD_LABELS[field] ?? field;
      collector.add(`${label}：${result.message}`, PublishApiErrorCodes.VALIDATION_FAILED, { platform, field });
    }
  }
}

function sameOptionalText(left?: string | null, right?: string | null): boolean {
  return (left?.trim() || "") === (right?.trim() || "");
}

function validatePublishedIdentityLocks(
  collector: PreflightCollector,
  platform: string,
  identity: IdentityPreflight | undefined,
  input: PreflightInput & LegacyPreflightFields,
  published: PublishedIdentitySnapshot,
): void {
  const name = identity?.name?.trim() ?? input.appName?.trim() ?? "";
  if (!appNamesEqualForLock(name, published.name)) {
    collector.add(
      `应用已发布，不能修改应用名称（须与商店一致：${published.name}）`,
      PublishApiErrorCodes.VALIDATION_FAILED,
      {
        platform,
        field: "appName",
      },
    );
  }
}