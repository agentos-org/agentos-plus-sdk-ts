import { open, readFile, stat } from "node:fs/promises";

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const TAIL_READ_WINDOWS = [65_536, 262_144, 1_048_576] as const;
const MAX_ZIP_ENTRIES = 20_000;

function findEocdSignature(data: Buffer): number {
  for (let index = data.length - 22; index >= 0; index--) {
    if (data.readUInt32LE(index) === EOCD_SIG) {
      return index;
    }
  }
  return -1;
}

function parseCentralDirectoryNames(centralDirectory: Buffer, entryCount: number): string[] {
  const names: string[] = [];
  let offset = 0;
  let parsed = 0;
  while (offset + 46 <= centralDirectory.length && parsed < entryCount) {
    const signature = centralDirectory.readUInt32LE(offset);
    if (signature !== CD_SIG) {
      break;
    }
    const nameLength = centralDirectory.readUInt16LE(offset + 28);
    const extraLength = centralDirectory.readUInt16LE(offset + 30);
    const commentLength = centralDirectory.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > centralDirectory.length) {
      break;
    }
    names.push(centralDirectory.toString("utf8", nameStart, nameEnd));
    offset = nameEnd + extraLength + commentLength;
    parsed++;
  }
  return names;
}

async function listZipEntryNamesFromCentralDirectory(zipPath: string): Promise<string[]> {
  const { size: fileSize } = await stat(zipPath);
  const handle = await open(zipPath, "r");
  try {
    let tail: Buffer | null = null;
    for (const window of TAIL_READ_WINDOWS) {
      const start = Math.max(0, fileSize - window);
      const length = fileSize - start;
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      if (findEocdSignature(buffer) >= 0) {
        tail = buffer;
        break;
      }
    }
    if (!tail) {
      throw new Error("zip EOCD not found");
    }

    const eocdIndex = findEocdSignature(tail);
    if (eocdIndex < 0) {
      throw new Error("zip EOCD not found");
    }
    if (eocdIndex >= 20 && tail.readUInt32LE(eocdIndex - 20) === ZIP64_LOCATOR_SIG) {
      throw new Error("zip64 unsupported in fast path");
    }

    const entryCount = tail.readUInt16LE(eocdIndex + 10);
    const cdSize = tail.readUInt32LE(eocdIndex + 12);
    const cdOffset = tail.readUInt32LE(eocdIndex + 16);
    if (entryCount <= 0 || cdSize <= 0) {
      throw new Error("zip central directory empty");
    }
    if (entryCount > MAX_ZIP_ENTRIES) {
      throw new Error("zip has too many entries");
    }
    if (cdOffset + cdSize > fileSize) {
      throw new Error("zip central directory out of range");
    }

    const cdBuffer = Buffer.alloc(cdSize);
    await handle.read(cdBuffer, 0, cdSize, cdOffset);
    return parseCentralDirectoryNames(cdBuffer, entryCount);
  } finally {
    await handle.close();
  }
}

async function listZipEntryNamesWithFflate(zipPath: string): Promise<string[]> {
  const bytes = await readFile(zipPath);
  const { unzipSync } = await import("fflate");
  const names: string[] = [];
  unzipSync(new Uint8Array(bytes), {
    filter: (file) => {
      names.push(file.name);
      return false;
    },
  });
  return names;
}

/** 列出 zip 内条目路径（跨平台，不依赖系统 unzip） */
export async function listZipEntryNames(zipPath: string): Promise<string[]> {
  try {
    const names = await listZipEntryNamesFromCentralDirectory(zipPath);
    if (names.length > 0) {
      return names;
    }
  } catch {
    // 降级到 fflate（ZIP64、异常 EOCD 等）
  }
  return listZipEntryNamesWithFflate(zipPath);
}