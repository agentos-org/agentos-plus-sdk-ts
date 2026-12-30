import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { postPlatformVersionsAfterPreflight } from "../api/platform-versions-submit.js";
import {
  resolveAppId,
  type AppsApi,
  type PlatformIdentitySubmission,
  type PlatformSubmissionItem,
  type PlatformSubmissionResult,
} from "../api/apps.js";
import type { HttpClient } from "../http/client.js";
import type { DeveloperApi } from "../api/developer.js";
import { type IdentityPreflight, type PreflightInput } from "../preflight/index.js";
import { runPreflightForSubmission } from "./preflight-context.js";
import type { PackageClient, PackageResult } from "../package/index.js";
import type { UploadClient } from "../upload/index.js";
import type { AssetType } from "../upload/types.js";
import {
  normalizeReusedObjectKey,
  resolvePublishAssetObjectKey,
} from "../assets/publish-asset-ref.js";

export type StoreSubmissionSummary = {
  platform: string;
  version: string;
  artifactPath: string;
  sizeBytes: number;
  sha256: string;
  releaseNotes?: string;
};

export type StoreSubmissionConfirmCallback = (summary: StoreSubmissionSummary[]) => Promise<boolean>;

export type StoreSubmissionPlatformRequest = {
  platform: string;
  version: string;
  supportedLanguages: string;
  releaseNotes?: string;
  minSupportedOsVersion?: string;
  /** WEB 平台部署地址；有值时不上传安装包 */
  deployUrl?: string;
  installerAssetType?: AssetType;
  package?: PackageResult;
  /**
   * LINUX 第二架构安装包（与 package 互补，支持 arm64+x64 在同一条 LINUX 平台版本记录中同时上传）。
   * 仅在 platform 为 LINUX/AGENTOS 时有效；linuxSecondaryInstallerAssetType 必须与 installerAssetType 互补。
   */
  linuxSecondaryPackage?: PackageResult;
  linuxSecondaryInstallerAssetType?: AssetType;
  /** 该平台自己的截图（1–5 张，含复用引用）；缺省时使用请求级 screenshotPaths */
  screenshotPaths?: string[];
};

export type StoreSubmissionRequest = {
  /** 须先通过 AppsApi.ensureApp / resolveAppIdByBundleId 获得 */
  appId: number | string;
  appName: string;
  bundleIdSuffix: string;
  bundleId: string;
  preflight: PreflightInput;
  platforms: StoreSubmissionPlatformRequest[];
  iconPath?: string;
  /**
   * 各平台共用的默认截图；平台项自带 `screenshotPaths` 时以平台项为准。
   * 每个平台最多 5 张（含复用的 store-object-key 引用）。
   */
  screenshotPaths?: string[];
  onProgress?: (message: string) => void;
  beforeBuild?: () => Promise<void>;
  confirm?: StoreSubmissionConfirmCallback;
};

export type StoreSubmissionResult = {
  appId: number | string;
  submission: PlatformSubmissionResult[];
};

function isWebPlatform(platform: string): boolean {
  return platform.trim().toUpperCase() === "WEB";
}

function assertPlatformSubmissionShape(p: StoreSubmissionPlatformRequest): void {
  if (isWebPlatform(p.platform)) {
    if (!p.deployUrl?.trim()) {
      throw new Error("WEB 平台需要 deployUrl");
    }
    return;
  }
  if (!p.package?.artifactPath || !p.installerAssetType) {
    throw new Error(`${p.platform} 平台需要安装包与 installerAssetType`);
  }
  if (!p.minSupportedOsVersion?.trim()) {
    throw new Error(`${p.platform} 平台需要 minSupportedOsVersion`);
  }
  // LINUX 双架构：第二包与 AssetType 必须与主包互补
  const upper = p.platform.trim().toUpperCase();
  if (p.linuxSecondaryPackage || p.linuxSecondaryInstallerAssetType) {
    if (upper !== "LINUX" && upper !== "AGENTOS") {
      throw new Error("仅 AgentOS (LINUX) 平台支持第二架构安装包");
    }
    if (!p.linuxSecondaryPackage?.artifactPath || !p.linuxSecondaryInstallerAssetType) {
      throw new Error("AgentOS 第二架构需要 linuxSecondaryPackage 与 linuxSecondaryInstallerAssetType");
    }
    const mainAsset = p.installerAssetType;
    const secondaryAsset = p.linuxSecondaryInstallerAssetType;
    const mainArch = mainAsset === "LINUX_ARM64_INSTALLER" ? "arm64" : mainAsset === "LINUX_X64_INSTALLER" ? "x64" : "";
    const secondaryArch = secondaryAsset === "LINUX_ARM64_INSTALLER" ? "arm64" : secondaryAsset === "LINUX_X64_INSTALLER" ? "x64" : "";
    if (!mainArch || !secondaryArch) {
      throw new Error("AgentOS 安装包类型必须为 LINUX_ARM64_INSTALLER 或 LINUX_X64_INSTALLER");
    }
    if (mainArch === secondaryArch) {
      throw new Error("AgentOS 两个架构安装包必须互补（一个 arm64、一个 x64）");
    }
  }
}

/** 商店提交编排：预检、上传、提交审核 */
export class StoreSubmission {
  constructor(
    private readonly developer: DeveloperApi,
    private readonly apps: AppsApi,
    private readonly upload: UploadClient,
    private readonly packager: PackageClient,
    private readonly http: HttpClient,
  ) {}

  async submit(req: StoreSubmissionRequest): Promise<StoreSubmissionResult> {
    const me = await this.developer.assertProfileComplete();

    const appId = resolveAppId({ id: req.appId });
    await assertAppMatchesBundleId(this.apps, appId, req.bundleId);

    const appDetail = await this.apps.getApp(appId);
    const app = appSummaryForPreflight(appDetail, appId);
    const preflightInput = buildPreflightFromRequest(req, me, app);
    await runPreflightForSubmission({ apps: this.apps, developer: this.developer }, preflightInput, appId);

    if (req.beforeBuild) {
      await req.beforeBuild();
    }

    const summaries: StoreSubmissionSummary[] = [];
    for (const p of req.platforms) {
      assertPlatformSubmissionShape(p);
      if (isWebPlatform(p.platform)) {
        summaries.push({
          platform: p.platform,
          version: p.version,
          artifactPath: p.deployUrl!.trim(),
          sizeBytes: 0,
          sha256: "",
          releaseNotes: p.releaseNotes,
        });
        continue;
      }
      const pkg = p.package!;
      const sha256 = await fileSha256(pkg.artifactPath);
      summaries.push({
        platform: p.platform,
        version: p.version,
        artifactPath: pkg.artifactPath,
        sizeBytes: pkg.sizeBytes,
        sha256,
        releaseNotes: p.releaseNotes,
      });
    }

    if (req.confirm) {
      const ok = await req.confirm(summaries);
      if (!ok) {
        throw new Error("用户未确认提交");
      }
    }

    let iconKey: string | undefined;
    if (req.iconPath?.trim()) {
      iconKey = await resolvePublishAssetObjectKey("ICON", req.iconPath, this.upload, req.onProgress);
    } else if (typeof appDetail.iconAssetKey === "string" && appDetail.iconAssetKey.trim()) {
      iconKey = normalizeReusedObjectKey(appDetail.iconAssetKey);
      req.onProgress?.(`复用商店图标 ${iconKey}`);
    }

    const submissionIdentity = buildSubmissionIdentity(preflightInput.identity, req, iconKey);

    // 多个平台引用同一文件/objectKey 时只上传一次
    const screenshotKeyCache = new Map<string, string>();
    const resolveScreenshotKeys = async (refs: string[]): Promise<string[]> => {
      const keys: string[] = [];
      for (const shot of refs) {
        let key = screenshotKeyCache.get(shot);
        if (!key) {
          key = await resolvePublishAssetObjectKey("SCREENSHOT", shot, this.upload, req.onProgress);
          screenshotKeyCache.set(shot, key);
        }
        keys.push(key);
      }
      return keys;
    };

    const submissions: PlatformSubmissionItem[] = [];
    for (const p of req.platforms) {
      assertPlatformSubmissionShape(p);
      const item: PlatformSubmissionItem = {
        platform: p.platform,
        version: p.version,
        releaseNotes: p.releaseNotes,
        supportedLanguages: p.supportedLanguages,
        screenshotAssetKeys: await resolveScreenshotKeys(p.screenshotPaths ?? req.screenshotPaths ?? []),
        iconObjectKey: iconKey,
      };
      if (submissionIdentity) {
        item.identity = submissionIdentity;
      }
      if (isWebPlatform(p.platform)) {
        item.deployUrl = p.deployUrl!.trim();
        submissions.push(item);
        continue;
      }
      item.minSupportedOsVersion = p.minSupportedOsVersion;
      req.onProgress?.(`上传 ${p.platform} 安装包…`);
      const installer = await this.upload.uploadPath(p.installerAssetType!, p.package!.artifactPath, {
        installerValidation: { appId },
        onProgress: (ev) => {
          if (ev.phase === "validation" && ev.validationStatus) {
            req.onProgress?.(`${p.platform} 安装包校验: ${ev.validationStatus}`);
          } else if (ev.phase === "upload") {
            req.onProgress?.(`${p.platform} 安装包上传中…`);
          }
        },
      });
      if (p.installerAssetType === "MAC_INSTALLER") {
        item.macInstallerAssetKey = installer.objectKey;
      } else if (p.installerAssetType === "WINDOWS_INSTALLER") {
        item.windowsInstallerAssetKey = installer.objectKey;
      } else if (p.installerAssetType === "LINUX_ARM64_INSTALLER") {
        item.linuxArm64InstallerAssetKey = installer.objectKey;
      } else if (p.installerAssetType === "LINUX_X64_INSTALLER") {
        item.linuxX64InstallerAssetKey = installer.objectKey;
      }

      // AgentOS 第二架构安装包：同一条 LINUX 平台版本记录中上传互补架构
      if (p.linuxSecondaryPackage?.artifactPath && p.linuxSecondaryInstallerAssetType) {
        req.onProgress?.(`上传 ${p.platform} 第二架构安装包…`);
        const secondary = await this.upload.uploadPath(
          p.linuxSecondaryInstallerAssetType,
          p.linuxSecondaryPackage.artifactPath,
          {
            installerValidation: { appId },
            onProgress: (ev) => {
              if (ev.phase === "validation" && ev.validationStatus) {
                req.onProgress?.(`${p.platform} 第二架构安装包校验: ${ev.validationStatus}`);
              } else if (ev.phase === "upload") {
                req.onProgress?.(`${p.platform} 第二架构安装包上传中…`);
              }
            },
          },
        );
        if (p.linuxSecondaryInstallerAssetType === "LINUX_ARM64_INSTALLER") {
          item.linuxArm64InstallerAssetKey = secondary.objectKey;
        } else if (p.linuxSecondaryInstallerAssetType === "LINUX_X64_INSTALLER") {
          item.linuxX64InstallerAssetKey = secondary.objectKey;
        }
      }
      submissions.push(item);
    }

    req.onProgress?.("提交审核…");
    const submission = await postPlatformVersionsAfterPreflight(this.http, appId, submissions);
    return { appId, submission };
  }

  /** 仅打包（不提交），便于 CLI `package` */
  async packageOnly(
    input: Parameters<PackageClient["packageArtifact"]>[0],
    hooks?: Parameters<PackageClient["packageArtifact"]>[1],
  ): Promise<PackageResult> {
    return this.packager.packageArtifact(input, hooks);
  }
}

async function fileSha256(path: string): Promise<string> {
  const buf = await readFile(path);
  return createHash("sha256").update(buf).digest("hex");
}

function optionalTrim(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

async function assertAppMatchesBundleId(
  apps: AppsApi,
  appId: number | string,
  bundleId: string,
): Promise<void> {
  const detail = await apps.getApp(appId);
  const stored = typeof detail.bundleId === "string" ? detail.bundleId.trim() : "";
  const expected = bundleId.trim();
  if (stored && expected && stored !== expected) {
    throw new Error(`appId ${appId} 对应 bundleId 为 ${stored}，与请求的 ${expected} 不一致`);
  }
}

function appSummaryForPreflight(
  detail: Record<string, unknown>,
  appId: number | string,
): { id: number | string; iconAssetKey?: string } {
  const icon =
    typeof detail.iconAssetKey === "string" ? detail.iconAssetKey : undefined;
  return { id: appId, iconAssetKey: icon };
}

function buildSubmissionIdentity(
  identity: IdentityPreflight | undefined,
  req: StoreSubmissionRequest,
  iconKey?: string,
): PlatformIdentitySubmission | undefined {
  const name = optionalTrim(identity?.name ?? req.appName);
  const englishDescription = optionalTrim(identity?.englishDescription);
  const categoryId = identity?.categoryId;
  if (!name || categoryId == null || !englishDescription) {
    return undefined;
  }
  const payload: PlatformIdentitySubmission = {
    name,
    categoryId,
    englishDescription,
  };
  const chineseAlias = optionalTrim(identity?.chineseAlias);
  if (chineseAlias) payload.chineseAlias = chineseAlias;
  const chineseDescription = optionalTrim(identity?.chineseDescription);
  if (chineseDescription) payload.chineseDescription = chineseDescription;
  const websiteUrl = optionalTrim(identity?.websiteUrl);
  if (websiteUrl) payload.websiteUrl = websiteUrl;
  const privacyUrl = optionalTrim(identity?.privacyUrl);
  if (privacyUrl) payload.privacyUrl = privacyUrl;
  const supportContact = optionalTrim(identity?.supportContact);
  if (supportContact) payload.supportUrl = supportContact;
  if (iconKey) payload.iconAssetKey = iconKey;
  return payload;
}

function buildPreflightFromRequest(
  req: StoreSubmissionRequest,
  me: { bundleIdPrefix?: string },
  app: { id?: number | string; appId?: number | string; iconAssetKey?: string; [key: string]: unknown } | null,
): PreflightInput {
  const base = req.preflight ?? {};
  return {
    ...base,
    bundleId: req.bundleId,
    bundleIdPrefix: me.bundleIdPrefix ?? base.bundleIdPrefix,
    bundleIdSuffix: req.bundleIdSuffix,
    screenshotPaths: req.screenshotPaths,
    identity: {
      name: req.appName,
      iconPath: req.iconPath,
      hasIconOnStore: Boolean(app && (app as { iconAssetKey?: string }).iconAssetKey),
      ...base.identity,
    },
    submissions: req.platforms.map((p) => {
      const linuxSlot =
        p.installerAssetType === "LINUX_ARM64_INSTALLER"
          ? "arm64"
          : p.installerAssetType === "LINUX_X64_INSTALLER"
            ? "x64"
            : undefined;
      const linuxSecondarySlot =
        p.linuxSecondaryInstallerAssetType === "LINUX_ARM64_INSTALLER"
          ? "arm64"
          : p.linuxSecondaryInstallerAssetType === "LINUX_X64_INSTALLER"
            ? "x64"
            : undefined;
      return {
        platform: p.platform,
        version: p.version,
        releaseNotes: p.releaseNotes,
        supportedLanguages: p.supportedLanguages,
        minSupportedOsVersion: p.minSupportedOsVersion,
        deployUrl: p.deployUrl,
        installerPath: p.package?.artifactPath,
        linuxSlot,
        linuxSecondaryInstallerPath: p.linuxSecondaryPackage?.artifactPath,
        linuxSecondarySlot,
        screenshotPaths: p.screenshotPaths,
      };
    }),
    isFirstRelease: base.isFirstRelease,
  };
}