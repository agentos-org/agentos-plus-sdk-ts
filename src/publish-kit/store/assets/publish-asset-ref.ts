import { access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import type { UploadClient } from "../upload/index.js";
import type { AssetType } from "../upload/types.js";

/** 显式声明复用商店已有 objectKey，提交时不重新上传 */
export const STORE_OBJECT_KEY_REF_PREFIX = "store-object-key:";

/** desktop-demo 等示例沿用的别名，与 {@link STORE_OBJECT_KEY_REF_PREFIX} 等价 */
export const STORE_ASSET_REF_PREFIX = "store-asset:";

const REUSE_PREFIXES = [STORE_OBJECT_KEY_REF_PREFIX, STORE_ASSET_REF_PREFIX] as const;

export type PublishAssetRef =
  | { kind: "local"; path: string }
  | { kind: "reuse"; objectKey: string };

export function storeObjectKeyRef(objectKey: string): string {
  return `${STORE_OBJECT_KEY_REF_PREFIX}${objectKey.trim()}`;
}

export function isUploadSessionObjectKey(objectKey: string): boolean {
  const normalized = objectKey.trim().replace(/^\/+/, "");
  return normalized.startsWith("uploads/") || normalized.includes("/uploads/");
}

/** 与商店 Web `normalizeReusedAssetKey` 一致 */
export function normalizeReusedObjectKey(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const pathname = new URL(trimmed).pathname.replace(/^\/+/, "");
      const filesIndex = pathname.indexOf("files/");
      if (filesIndex >= 0) {
        return pathname.slice(filesIndex + "files/".length);
      }
      return pathname;
    } catch {
      // fall through
    }
  }

  const filesIndex = trimmed.indexOf("/files/");
  if (filesIndex >= 0) {
    return trimmed.slice(filesIndex + "/files/".length).replace(/^\/+/, "");
  }

  return trimmed.replace(/^\/+/, "");
}

function isPersistedStoreObjectKey(objectKey: string): boolean {
  const key = normalizeReusedObjectKey(objectKey);
  if (!key || isUploadSessionObjectKey(key)) {
    return false;
  }
  return (
    key.startsWith("uploads/") ||
    key.startsWith("agent-store/") ||
    /^\d+\/\d+\//.test(key)
  );
}

function parseExplicitReuseRef(value: string): PublishAssetRef | null {
  for (const prefix of REUSE_PREFIXES) {
    if (value.startsWith(prefix)) {
      const objectKey = normalizeReusedObjectKey(value.slice(prefix.length));
      if (!objectKey) {
        return null;
      }
      return { kind: "reuse", objectKey };
    }
  }
  return null;
}

/** 同步解析：仅识别带前缀的复用标记，其余视为本地路径字符串 */
export function parsePublishAssetRefSync(value: string): PublishAssetRef | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const explicit = parseExplicitReuseRef(trimmed);
  if (explicit) {
    return explicit;
  }
  return { kind: "local", path: trimmed };
}

/**
 * 区分本地文件与商店已持久化的 objectKey（与 Web 提交流程一致）。
 * 本地可读则上传；否则若符合持久化 key 规则则复用。
 */
export async function classifyPublishAssetRef(value: string): Promise<PublishAssetRef> {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("素材路径为空");
  }

  const explicit = parseExplicitReuseRef(trimmed);
  if (explicit) {
    return explicit;
  }

  try {
    await access(trimmed, fsConstants.R_OK);
    return { kind: "local", path: trimmed };
  } catch {
  }

  const normalized = normalizeReusedObjectKey(trimmed);
  if (isPersistedStoreObjectKey(normalized)) {
    return { kind: "reuse", objectKey: normalized };
  }

  return { kind: "local", path: trimmed };
}

export async function resolvePublishAssetObjectKey(
  assetType: Extract<AssetType, "ICON" | "SCREENSHOT">,
  value: string,
  upload: UploadClient,
  onProgress?: (message: string) => void,
): Promise<string> {
  const ref = await classifyPublishAssetRef(value);
  if (ref.kind === "reuse") {
    onProgress?.(
      assetType === "ICON" ? `复用商店图标 ${ref.objectKey}` : `复用商店截图 ${ref.objectKey}`,
    );
    return ref.objectKey;
  }
  onProgress?.(assetType === "ICON" ? "上传图标…" : `上传截图 ${ref.path}…`);
  const stored = await upload.uploadPath(assetType, ref.path);
  return stored.objectKey;
}