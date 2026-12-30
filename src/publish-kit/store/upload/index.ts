import { basename } from "node:path";
import { stat } from "node:fs/promises";
import type { HttpClient } from "../http/client.js";
import type { StoredObject, UploadSession } from "../http/types.js";
import { AgentStoreError } from "../errors/index.js";
import type { AssetType, UploadOptions } from "./types.js";
import { uploadViaBackendMultipart } from "./transport/backend.js";
import { uploadViaPresignedMultipart } from "./transport/presigned.js";
import { validateAssetBeforeUpload } from "./asset-local.js";
import { installerRequiresBackendPolling, waitInstallerValidation } from "./validation.js";
import { PublishApiErrorCodes } from "../preflight/codes.js";

export class UploadClient {
  constructor(private readonly http: HttpClient) {}

  async uploadPath(assetType: AssetType, filePath: string, opts: UploadOptions = {}): Promise<StoredObject> {
    if ((assetType as string) === "BANNER") {
      throw new AgentStoreError(
        "商店横幅图由服务端生成，SDK 不允许上传",
        "validation_failed",
        PublishApiErrorCodes.VALIDATION_FAILED,
      );
    }
    const sizeBytes = (await stat(filePath)).size;
    const filename = basename(filePath);
    const contentType = opts.contentType ?? guessContentType(filename);

    await validateAssetBeforeUpload(assetType, filePath, sizeBytes);

    opts.onProgress?.({ phase: "session", loaded: 0, total: sizeBytes });

    const session = await this.http.fetchApi<UploadSession>("/dev/files/upload-session", {
      method: "POST",
      body: { type: assetType, filename, contentType, sizeBytes },
    });

    try {
      await this.transfer(session, filePath, sizeBytes, opts);
      opts.onProgress?.({ phase: "complete", loaded: sizeBytes, total: sizeBytes });

      const stored = await this.http.fetchApi<StoredObject>("/dev/files/complete", {
        method: "POST",
        body: { uploadSessionId: session.uploadSessionId, objectKey: session.objectKey },
      });

      const validationCtx = opts.installerValidation;
      const needsInstallerPoll =
        validationCtx && installerRequiresBackendPolling(assetType, filename);

      if (needsInstallerPoll && validationCtx) {
        opts.onProgress?.({ phase: "validation", loaded: sizeBytes, total: sizeBytes });
        await waitInstallerValidation(this.http, {
          appId: validationCtx.appId,
          uploadSessionId: session.uploadSessionId,
          objectKey: stored.objectKey,
          assetType,
          filename,
          signal: opts.signal,
          onUpdate: (state) => {
            opts.onValidationUpdate?.(state);
            opts.onProgress?.({
              phase: "validation",
              loaded: sizeBytes,
              total: sizeBytes,
              validationStatus: state.validationStatus,
            });
          },
        });
      }

      return stored;
    } catch (err) {
      await this.discard(session.objectKey).catch(() => undefined);
      throw new AgentStoreError(
        err instanceof Error ? err.message : "上传失败",
        "upload_failed",
      );
    }
  }

  async discard(objectKey: string): Promise<void> {
    await this.http.fetchApi<void>("/dev/files/discard", {
      method: "POST",
      body: { objectKey },
    });
  }

  private async transfer(
    session: UploadSession,
    filePath: string,
    sizeBytes: number,
    opts: UploadOptions,
  ): Promise<void> {
    switch (session.method) {
      case "BACKEND_MULTIPART":
        await uploadViaBackendMultipart(this.http, session, filePath, opts);
        return;
      case "ALIYUN_OSS_PRESIGNED_MULTIPART":
        await uploadViaPresignedMultipart(this.http, session, filePath, sizeBytes, opts);
        return;
      case "ALIYUN_OSS_STS_MULTIPART":
        throw new AgentStoreError(
          "当前环境为 OSS STS 分片，请在后端启用 ALIYUN_OSS_PRESIGNED_MULTIPART 或使用 local 存储",
          "upload_failed",
          "MULTIPART_NOT_SUPPORTED",
        );
      default:
        throw new AgentStoreError(`未知上传方式: ${session.method}`, "upload_failed");
    }
  }
}

function guessContentType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".agt")) return "application/gzip";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}

export type { AssetType, UploadOptions, UploadProgress } from "./types.js";