import { platform } from "node:os";
import { basename, join } from "node:path";
import { AgentStoreError } from "../errors/index.js";
import { buildAgtPackage, type AgtManifest } from "./agt.js";
import { zipDirectory, zipPath } from "./zip.js";

export type PackagePlatform = "macos" | "windows" | "agentos_arm64" | "agentos_x64";

export type PackageArtifactInput = {
  platform: PackagePlatform;
  /** macOS: .app 目录或二进制；Windows: .exe 路径；AgentOS: payload 目录 */
  sourcePath: string;
  outputDir?: string;
  agtManifest?: AgtManifest;
};

export type PackageResult = {
  platform: PackagePlatform;
  artifactPath: string;
  sizeBytes: number;
};

export type BuildHook = () => Promise<void>;

export class PackageClient {
  async packageArtifact(
    input: PackageArtifactInput,
    hooks: { beforePackage?: BuildHook } = {},
  ): Promise<PackageResult> {
    if (hooks.beforePackage) {
      await hooks.beforePackage();
    }

    const outDir = input.outputDir ?? join(process.cwd(), "dist", "agent-store-package");
    const stamp = Date.now();

    switch (input.platform) {
      case "macos": {
        if (platform() !== "darwin") {
          throw new AgentStoreError("macOS 安装包只能在 macOS 上打包", "package_failed");
        }
        const zipOut = join(outDir, `macos-${stamp}.zip`);
        const isDir = input.sourcePath.endsWith(".app");
        const result = isDir
          ? await zipDirectory(input.sourcePath, zipOut, basename(input.sourcePath))
          : await zipPath(input.sourcePath, zipOut);
        return { platform: input.platform, artifactPath: result.path, sizeBytes: result.sizeBytes };
      }
      case "windows": {
        if (platform() !== "win32") {
          throw new AgentStoreError("Windows 安装包只能在 Windows 上打包", "package_failed");
        }
        const zipOut = join(outDir, `windows-${stamp}.zip`);
        const result = await zipPath(input.sourcePath, zipOut);
        return { platform: input.platform, artifactPath: result.path, sizeBytes: result.sizeBytes };
      }
      case "agentos_arm64":
      case "agentos_x64": {
        if (!input.agtManifest) {
          throw new AgentStoreError("AgentOS 打包需要 agtManifest", "package_failed");
        }
        const arch = input.platform === "agentos_arm64" ? "arm64" : "x64";
        const agtOut = join(outDir, `agentos-${arch}-${stamp}.agt`);
        const result = await buildAgtPackage({
          outputPath: agtOut,
          manifest: { ...input.agtManifest, architecture: arch },
          payloadDir: input.sourcePath,
        });
        return { platform: input.platform, artifactPath: result.path, sizeBytes: result.sizeBytes };
      }
      default:
        throw new AgentStoreError(`未知平台: ${input.platform}`, "package_failed");
    }
  }
}

export { buildAgtPackage, zipDirectory, zipPath };
export type { AgtManifest };