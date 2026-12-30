import { access, open } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { AgentStoreError } from "../errors/index.js";
import { PublishApiErrorCodes } from "../preflight/codes.js";
import type { AssetType } from "./types.js";

const DISALLOWED_ASSET_TYPES = new Set(["BANNER"]);

const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_EXT = new Set([".png", ".jpg", ".jpeg"]);

/** 素材本地预检：通过后即可创建 upload-session / 直传 OSS，不等服务端校验 */
export async function validateAssetBeforeUpload(
  assetType: AssetType,
  filePath: string,
  sizeBytes: number,
): Promise<void> {
  const issues: string[] = [];

  if (DISALLOWED_ASSET_TYPES.has(assetType as string)) {
    throw new AgentStoreError(
      "商店横幅图由服务端生成，SDK 不允许上传",
      "validation_failed",
      PublishApiErrorCodes.VALIDATION_FAILED,
    );
  }

  try {
    await access(filePath, fsConstants.R_OK);
  } catch {
    issues.push(`文件不可读: ${filePath}`);
  }

  const ext = fileExtension(filePath);

  if (assetType === "SCREENSHOT") {
    const imageOk = ALLOWED_IMAGE_EXT.has(ext) || (await isAllowedImageFile(filePath));
    if (!imageOk) {
      issues.push("应用截图仅支持 PNG、JPEG 格式");
    }
    if (sizeBytes > SCREENSHOT_MAX_BYTES) {
      issues.push("应用截图大小不能超过 5MB");
    }
  }

  if (assetType === "ICON") {
    const imageOk = ALLOWED_IMAGE_EXT.has(ext) || (await isAllowedImageFile(filePath));
    if (!imageOk) {
      issues.push("应用图标仅支持 PNG、JPEG 格式");
    }
  }

  if (issues.length > 0) {
    const code =
      assetType === "SCREENSHOT" && sizeBytes > SCREENSHOT_MAX_BYTES
        ? PublishApiErrorCodes.SCREENSHOT_SIZE_EXCEEDED
        : PublishApiErrorCodes.VALIDATION_FAILED;
    throw new AgentStoreError(issues.join("；"), "validation_failed", code);
  }
}

function fileExtension(filePath: string): string {
  const name = filePath.trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot) : "";
}

function imageExtFromMagic(buf: Buffer): ".png" | ".jpg" | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return ".png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return ".jpg";
  }
  return null;
}

async function isAllowedImageFile(filePath: string): Promise<boolean> {
  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buf, 0, 12, 0);
    return imageExtFromMagic(buf.subarray(0, bytesRead)) !== null;
  } finally {
    await handle.close();
  }
}