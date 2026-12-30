import { open } from "node:fs/promises";
import type { HttpClient } from "../../http/client.js";
import type { PresignedMultipartInit, PresignedPartUrl, UploadSession } from "../../http/types.js";
import type { UploadOptions } from "../types.js";

export async function uploadViaPresignedMultipart(
  http: HttpClient,
  session: UploadSession,
  filePath: string,
  sizeBytes: number,
  opts: UploadOptions = {},
): Promise<string> {
  const init = await http.fetchApi<PresignedMultipartInit>(
    `/dev/files/upload-sessions/${session.uploadSessionId}/multipart/init`,
    { method: "POST", body: {} },
  );

  const partSize = init.partSize;
  const partCount = init.partCount;
  const parts: { partNumber: number; etag: string }[] = [];

  const fileHandle = await open(filePath, "r");
  let loaded = 0;

  try {
    for (let partNumber = 1; partNumber <= partCount; partNumber++) {
      if (opts.signal?.aborted) {
        throw new Error("上传已取消");
      }
      const start = (partNumber - 1) * partSize;
      const length = Math.min(partSize, sizeBytes - start);
      const buffer = Buffer.alloc(length);
      await fileHandle.read(buffer, 0, length, start);

      const presigned = await http.fetchApi<PresignedPartUrl>(
        `/dev/files/upload-sessions/${session.uploadSessionId}/multipart/parts/${partNumber}/presign`,
        { method: "POST", body: { contentLength: length } },
      );

      const headers = new Headers(presigned.headers ?? {});
      if (!headers.has("Content-Length")) {
        headers.set("Content-Length", String(length));
      }

      const putRes = await fetch(presigned.url, {
        method: "PUT",
        headers,
        body: buffer,
        signal: opts.signal,
      });

      if (!putRes.ok) {
        throw new Error(`分片 ${partNumber} 上传失败: ${putRes.status}`);
      }

      const etag = putRes.headers.get("etag")?.replaceAll('"', "") ?? "";
      parts.push({ partNumber, etag });
      loaded += length;
      opts.onProgress?.({
        phase: "upload",
        loaded,
        total: sizeBytes,
        part: partNumber,
        partCount,
      });
    }
  } catch (err) {
    try {
      await http.fetchApi<void>(
        `/dev/files/upload-sessions/${session.uploadSessionId}/multipart/abort`,
        { method: "POST", body: { uploadId: init.uploadId } },
      );
    } catch {
      // ignore abort errors
    }
    throw err;
  } finally {
    await fileHandle.close();
  }

  await http.fetchApi<void>(
    `/dev/files/upload-sessions/${session.uploadSessionId}/multipart/complete`,
    {
      method: "POST",
      body: { uploadId: init.uploadId, parts },
    },
  );

  return init.uploadId;
}