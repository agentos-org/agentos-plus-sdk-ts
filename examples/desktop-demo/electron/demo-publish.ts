import { stat } from "node:fs/promises";
import type {
  StoreClient,
  AssetType,
  IdentityPreflight,
  PackageResult,
  PreflightInput,
  StoreSubmissionPlatformRequest,
} from "agentos-plus-sdk-ts/publish/store";

export type DemoPlatformCode = "WEB" | "MAC" | "WINDOWS" | "LINUX";
export type DemoArtifactMode = "upload" | "package";

export type DemoPublishInput = {
  /** 须先「定位 / 创建应用」取得 */
  appId?: number | string;
  appName: string;
  bundleIdSuffix: string;
  version: string;
  deployUrl?: string;
  releaseNotes?: string;
  supportedLanguages: string;
  englishDescription: string;
  chineseAlias?: string;
  chineseDescription?: string;
  websiteUrl?: string;
  privacyUrl?: string;
  /** 支持网站或联系方式（可填网站或文本，留空亦可） */
  supportContact?: string;
  categoryId: number;
  iconPath: string;
  /** 当前 `platform` 的截图（1–5 张，含 store-object-key: 复用引用），随平台项提交 */
  screenshotPaths: string[];
  platform: DemoPlatformCode;
  artifactMode: DemoArtifactMode;
  /** AgentOS arm64 安装包（与 installerPathX64 至少填一个） */
  installerPath?: string;
  /** AgentOS x64 安装包（与 installerPath 至少填一个） */
  installerPathX64?: string;
  minSupportedOsVersion?: string;
};

export function buildDemoIdentityPreflight(input: DemoPublishInput): IdentityPreflight {
  return {
    name: input.appName,
    categoryId: input.categoryId,
    englishDescription: input.englishDescription,
    chineseAlias: input.chineseAlias,
    chineseDescription: input.chineseDescription,
    websiteUrl: input.websiteUrl,
    privacyUrl: input.privacyUrl,
    supportContact: input.supportContact,
    iconPath: input.iconPath,
  };
}

export function agentOsVersionListPlatform(code: DemoPlatformCode): string {
  if (code === "MAC") return "MAC";
  if (code === "WINDOWS") return "WINDOWS";
  return "LINUX";
}

function submissionPlatform(code: DemoPlatformCode): string {
  return code === "LINUX" ? "LINUX" : code;
}

type LinuxInstallerSlots = {
  primaryPath: string;
  primarySlot: "arm64" | "x64";
  secondaryPath?: string;
  secondarySlot?: "arm64" | "x64";
};

function resolveLinuxInstallerSlots(input: DemoPublishInput): LinuxInstallerSlots | null {
  const arm64 = input.installerPath?.trim() ?? "";
  const x64 = input.installerPathX64?.trim() ?? "";
  if (arm64 && x64) {
    return {
      primaryPath: arm64,
      primarySlot: "arm64",
      secondaryPath: x64,
      secondarySlot: "x64",
    };
  }
  if (arm64) {
    return { primaryPath: arm64, primarySlot: "arm64" };
  }
  if (x64) {
    return { primaryPath: x64, primarySlot: "x64" };
  }
  return null;
}

function assetTypeForLinuxSlot(slot: "arm64" | "x64"): AssetType {
  return slot === "arm64" ? "LINUX_ARM64_INSTALLER" : "LINUX_X64_INSTALLER";
}

function packagePlatformForLinuxSlot(slot: "arm64" | "x64"): PackageResult["platform"] {
  return slot === "arm64" ? "agentos_arm64" : "agentos_x64";
}

export function buildPreflightSubmissions(
  input: DemoPublishInput,
  artifactPath?: string,
): PreflightInput["submissions"] {
  const platform = submissionPlatform(input.platform);
  const base = {
    platform,
    version: input.version,
    releaseNotes: input.releaseNotes,
    supportedLanguages: input.supportedLanguages,
    screenshotPaths: input.screenshotPaths,
  };
  if (input.platform === "WEB") {
    return [{ ...base, deployUrl: input.deployUrl }];
  }
  if (input.platform === "LINUX") {
    const slots = resolveLinuxInstallerSlots(input);
    if (!slots) {
      return [
        {
          ...base,
          minSupportedOsVersion: input.minSupportedOsVersion,
          installerPath: undefined,
          linuxSlot: undefined,
        },
      ];
    }
    return [
      {
        ...base,
        minSupportedOsVersion: input.minSupportedOsVersion,
        installerPath: artifactPath ?? slots.primaryPath,
        linuxSlot: slots.primarySlot,
        linuxSecondaryInstallerPath: slots.secondaryPath,
        linuxSecondarySlot: slots.secondarySlot,
      },
    ];
  }
  const path = artifactPath ?? input.installerPath;
  return [
    {
      ...base,
      minSupportedOsVersion: input.minSupportedOsVersion,
      installerPath: path,
    },
  ];
}

async function resolveNonLinuxArtifactPath(input: DemoPublishInput): Promise<string> {
  const path = input.installerPath?.trim();
  if (!path) {
    throw new Error("请选择要上传的安装包");
  }
  return path;
}

export async function buildSubmissionPlatforms(
  storeClient: StoreClient,
  input: DemoPublishInput,
  _bundleId: string,
  _onProgress?: (message: string) => void,
): Promise<StoreSubmissionPlatformRequest[]> {
  if (input.platform === "WEB") {
    return [
      {
        platform: "WEB",
        version: input.version,
        supportedLanguages: input.supportedLanguages,
        releaseNotes: input.releaseNotes,
        deployUrl: input.deployUrl,
        screenshotPaths: input.screenshotPaths,
      },
    ];
  }

  if (input.platform === "LINUX") {
    const slots = resolveLinuxInstallerSlots(input);
    if (!slots) {
      throw new Error("请至少上传一个 AgentOS 架构安装包（arm64 或 x64）");
    }
    const primarySize = (await stat(slots.primaryPath)).size;
    const request: StoreSubmissionPlatformRequest = {
      platform: "LINUX",
      version: input.version,
      supportedLanguages: input.supportedLanguages,
      releaseNotes: input.releaseNotes,
      minSupportedOsVersion: input.minSupportedOsVersion,
      screenshotPaths: input.screenshotPaths,
      installerAssetType: assetTypeForLinuxSlot(slots.primarySlot),
      package: {
        platform: packagePlatformForLinuxSlot(slots.primarySlot),
        artifactPath: slots.primaryPath,
        sizeBytes: primarySize,
      },
    };
    if (slots.secondaryPath && slots.secondarySlot) {
      const secondarySize = (await stat(slots.secondaryPath)).size;
      request.linuxSecondaryPackage = {
        platform: packagePlatformForLinuxSlot(slots.secondarySlot),
        artifactPath: slots.secondaryPath,
        sizeBytes: secondarySize,
      };
      request.linuxSecondaryInstallerAssetType = assetTypeForLinuxSlot(slots.secondarySlot);
    }
    return [request];
  }

  const artifactPath = await resolveNonLinuxArtifactPath(input);
  const sizeBytes = (await stat(artifactPath)).size;
  const installerAssetType: AssetType =
    input.platform === "MAC" ? "MAC_INSTALLER" : "WINDOWS_INSTALLER";
  const packagePlatform: PackageResult["platform"] =
    input.platform === "MAC" ? "macos" : "windows";

  return [
    {
      platform: submissionPlatform(input.platform),
      version: input.version,
      supportedLanguages: input.supportedLanguages,
      releaseNotes: input.releaseNotes,
      minSupportedOsVersion: input.minSupportedOsVersion,
      screenshotPaths: input.screenshotPaths,
      installerAssetType,
      package: {
        platform: packagePlatform,
        artifactPath,
        sizeBytes,
      },
    },
  ];
}