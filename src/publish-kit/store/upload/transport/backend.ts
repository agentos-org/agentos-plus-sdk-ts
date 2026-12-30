import { readFile, stat } from "node:fs/promises";
import type { HttpClient } from "../../http/client.js";
import type { UploadSession } from "../../http/types.js";
import type { UploadOptions } from "../types.js";

export async function uploadViaBackendMultipart(
  http: HttpClient,
  session: UploadSession,
  filePath: string,
  opts: UploadOptions = {},
): Promise<void> {
  const size = (await stat(filePath)).size;
  opts.onProgress?.({ phase: "upload", loaded: 0, total: size });

  const form = new FormData();
  const data = await readFile(filePath);
  const name = filePath.split("/").pop() ?? "file";
  form.append("file", new Blob([data]), name);

  const res = await http.fetchRaw(`/dev/files/upload-session/${session.uploadSessionId}/content`, {
    method: "POST",
    body: form as unknown as NonNullable<RequestInit["body"]>,
    headers: {},
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`后端直传失败: ${res.status} ${text}`);
  }
  opts.onProgress?.({ phase: "upload", loaded: size, total: size });
}