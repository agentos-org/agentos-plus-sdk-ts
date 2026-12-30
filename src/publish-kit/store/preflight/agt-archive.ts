import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { extract } from "tar-stream";
import { InstallerValidationErrorCode } from "./installer-validation-codes.js";

/** 与商店后端 installer-validation.app-json-max-bytes 默认值一致 */
export const APP_JSON_MAX_BYTES = 262_144;

export type AgtArchiveInspectResult =
  | { ok: true; appJsonText: string }
  | { ok: false; code: string };

/** S1：gzip+tar、路径安全、定位并读取 app.json */
export async function readAgtAppJson(archivePath: string): Promise<AgtArchiveInspectResult> {
  if (!(await hasGzipMagic(archivePath))) {
    return { ok: false, code: InstallerValidationErrorCode.UNREADABLE };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: AgtArchiveInspectResult) => {
      if (settled) {
        return;
      }
      settled = true;
      input.destroy();
      gunzip.destroy();
      parser.destroy();
      resolve(result);
    };

    const parser = extract();
    const gunzip = createGunzip();
    const input = createReadStream(archivePath);

    parser.on("entry", (header, entry, next) => {
      entry.on("error", () => {
        finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
      });
      if (!isSafeEntryName(header.name)) {
        finish({ ok: false, code: InstallerValidationErrorCode.AGT_UNSAFE_PATH });
        return;
      }
      if (header.type === "directory") {
        entry.on("end", next);
        entry.resume();
        return;
      }
      const name = normalizeTarEntryName(header.name);
      if (name !== "app.json" && !name.endsWith("/app.json")) {
        entry.on("end", next);
        entry.resume();
        return;
      }
      const size = header.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > APP_JSON_MAX_BYTES) {
        finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
        return;
      }
      const chunks: Buffer[] = [];
      let read = 0;
      entry.on("data", (chunk: unknown) => {
        if (!(chunk instanceof Uint8Array)) {
          finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
          return;
        }
        read += chunk.length;
        if (read > APP_JSON_MAX_BYTES) {
          finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      entry.on("end", () => {
        if (read !== size) {
          finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
          return;
        }
        try {
          const appJsonText = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
          finish({ ok: true, appJsonText });
        } catch {
          finish({ ok: false, code: InstallerValidationErrorCode.APP_JSON_MALFORMED });
        }
      });
    });

    parser.on("error", () => {
      finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
    });
    gunzip.on("error", () => {
      finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
    });
    input.on("error", () => {
      finish({ ok: false, code: InstallerValidationErrorCode.UNREADABLE });
    });
    parser.on("finish", () => {
      finish({ ok: false, code: InstallerValidationErrorCode.APP_JSON_NOT_FOUND });
    });

    input.pipe(gunzip).pipe(parser);
  });
}

async function hasGzipMagic(archivePath: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(archivePath, "r");
    const buf = Buffer.alloc(2);
    const { bytesRead } = await handle.read(buf, 0, 2, 0);
    return bytesRead === 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

function isSafeEntryName(rawName: string): boolean {
  const normalized = rawName.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-z]:/i.test(normalized)) {
    return false;
  }
  for (let index = 0; index < rawName.length; index++) {
    const c = rawName.charCodeAt(index);
    if (c <= 0x1f || c === 0x7f) {
      return false;
    }
  }
  for (const segment of normalized.split("/")) {
    if (segment === "..") {
      return false;
    }
  }
  return true;
}

function normalizeTarEntryName(name: string): string {
  let normalized = name.replace(/\\/g, "/").trim();
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}
