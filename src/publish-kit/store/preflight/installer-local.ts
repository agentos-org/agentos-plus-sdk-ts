import { readAgtAppJson } from "./agt-archive.js";
import {
  collectAgtManifestPreflightCodes,
  collectAgtManifestPreflightCodesFromJson,
} from "./agt-manifest-preflight.js";
import { InstallerValidationErrorCode } from "./installer-validation-codes.js";
import {
  formatInstallerScopedMessage,
  localizeInstallerValidationErrorCode,
} from "./installer-validation-messages.js";
import { listZipEntryNames } from "../package/zip-list-entries.js";
import { PreflightCollector } from "./collector.js";
import { resolvePlatformSlot } from "./platform-slot.js";

/** 与后端 ZipPackageInspector.shouldIgnorePath 一致：忽略 __MACOSX/ 与以 ._ 开头的条目 */
function shouldIgnoreZipEntry(name: string): boolean {
  const normalized = name.replace(/\\/g, "/");
  return normalized.startsWith("__MACOSX/") || normalized.startsWith("._");
}

export async function inspectInstallerArtifact(
  collector: PreflightCollector,
  platform: string,
  installerPath: string | undefined,
  expectedBundleId?: string,
  expectedArch?: "arm64" | "x64",
): Promise<void> {
  if (!installerPath?.trim()) {
    return;
  }
  const platformSlot = resolvePlatformSlot(platform, expectedArch);
  const lower = installerPath.toLowerCase();
  if (lower.endsWith(".zip")) {
    await inspectZip(collector, platform, installerPath, platformSlot);
    return;
  }
  if (lower.endsWith(".agt")) {
    await inspectAgt(collector, platform, installerPath, expectedBundleId, expectedArch, platformSlot);
  }
}

function addInstallerIssue(
  collector: PreflightCollector,
  platform: string,
  code: string,
  platformSlot?: string,
): void {
  const body = localizeInstallerValidationErrorCode(code, { locale: "zh", platformSlot });
  const message = formatInstallerScopedMessage(body, platformSlot, "zh");
  collector.add(message, code, { platform, field: "installer" });
}

async function inspectZip(
  collector: PreflightCollector,
  platform: string,
  zipPath: string,
  platformSlot?: string,
): Promise<void> {
  let names: string[];
  try {
    names = await listZipEntryNames(zipPath);
  } catch {
    addInstallerIssue(collector, platform, InstallerValidationErrorCode.UNREADABLE, platformSlot);
    return;
  }
  if (names.length === 0) {
    addInstallerIssue(collector, platform, InstallerValidationErrorCode.MAIN_BINARY_NOT_FOUND, platformSlot);
    return;
  }
  const filtered = names.filter((n) => !shouldIgnoreZipEntry(n));
  const slot = platform.toUpperCase();
  if (slot === "MAC" || slot === "MACOS") {
    const hasApp = filtered.some((n) => n.includes(".app/") || n.endsWith(".app"));
    if (!hasApp) {
      addInstallerIssue(collector, platform, InstallerValidationErrorCode.MAIN_BINARY_NOT_FOUND, platformSlot);
    }
    return;
  }
  if (slot === "WINDOWS" || slot === "WIN") {
    const hasExe = filtered.some((n) => {
      const l = n.toLowerCase();
      return l.endsWith(".exe") || l.includes(".exe/");
    });
    if (!hasExe) {
      addInstallerIssue(collector, platform, InstallerValidationErrorCode.MAIN_BINARY_NOT_FOUND, platformSlot);
    }
    return;
  }
  if (slot === "LINUX" || slot === "AGENTOS") {
    addInstallerIssue(collector, platform, InstallerValidationErrorCode.MAIN_BINARY_NOT_FOUND, platformSlot);
  }
}

async function inspectAgt(
  collector: PreflightCollector,
  platform: string,
  agtPath: string,
  expectedBundleId?: string,
  expectedArch?: "arm64" | "x64",
  platformSlot?: string,
): Promise<void> {
  const archive = await readAgtAppJson(agtPath);
  if (!archive.ok) {
    addInstallerIssue(collector, platform, archive.code, platformSlot);
    return;
  }

  const codes = collectAgtManifestPreflightCodesFromJson(archive.appJsonText, {
    expectedBundleId,
    expectedArch,
    platformSlot,
  });
  for (const code of codes) {
    addInstallerIssue(collector, platform, code, platformSlot);
  }
}

/** 供测试或 CLI：直接校验已解析的 manifest */
export function inspectAgtManifestRecord(
  collector: PreflightCollector,
  platform: string,
  manifest: Record<string, unknown>,
  ctx: { expectedBundleId?: string; expectedArch?: "arm64" | "x64" },
): void {
  const platformSlot = resolvePlatformSlot(platform, ctx.expectedArch);
  const codes = collectAgtManifestPreflightCodes(manifest, {
    ...ctx,
    platformSlot,
  });
  for (const code of codes) {
    addInstallerIssue(collector, platform, code, platformSlot);
  }
}
