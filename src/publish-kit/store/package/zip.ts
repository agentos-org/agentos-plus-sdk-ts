import { createReadStream, createWriteStream, type ReadStream, type Stats } from "node:fs";
import { lstat, mkdir, readdir, readlink, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import ZipStream, { type FileDataInput } from "zip-stream";

type ZipInput = { archive: ZipStream; streams: Set<ReadStream> };

export async function zipPath(sourcePath: string, outputZipPath: string): Promise<{ path: string; sizeBytes: number }> {
  if (resolve(sourcePath) === resolve(outputZipPath)) {
    throw new Error("ZIP output must differ from the source");
  }
  return writeZip(outputZipPath, async (input) => {
    await appendPath(input, sourcePath, basename(sourcePath));
  });
}

export async function zipDirectory(
  sourceDir: string,
  outputZipPath: string,
  archiveRootName?: string,
): Promise<{ path: string; sizeBytes: number }> {
  if (resolve(sourceDir) === resolve(outputZipPath)) {
    throw new Error("ZIP output must differ from the source directory");
  }
  const outputPath = resolve(outputZipPath);
  return writeZip(outputZipPath, async (input) => {
    await appendDirectory(input, sourceDir, archiveRootName ?? "", outputPath);
  });
}

async function writeZip(
  outputZipPath: string,
  writeEntries: (input: ZipInput) => Promise<void>,
): Promise<{ path: string; sizeBytes: number }> {
  await mkdir(dirname(outputZipPath), { recursive: true });
  const archive = new ZipStream({ zlib: { level: 9 } });
  const streams = new Set<ReadStream>();
  const produce = async () => {
    try {
      await writeEntries({ archive, streams });
      archive.finalize();
    } catch (error) {
      archive.destroy(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  };
  try {
    await Promise.all([pipeline(archive, createWriteStream(outputZipPath)), produce()]);
  } catch (error) {
    for (const stream of streams) stream.destroy();
    archive.destroy();
    throw error;
  }
  return { path: outputZipPath, sizeBytes: (await stat(outputZipPath)).size };
}

async function appendDirectory(input: ZipInput, directory: string, prefix: string, outputPath: string): Promise<void> {
  for (const name of await readdir(directory)) {
    const path = join(directory, name);
    if (resolve(path) === outputPath) continue;
    const entryName = prefix ? `${prefix}/${name}` : name;
    const isDirectory = await appendPath(input, path, entryName);
    if (isDirectory) await appendDirectory(input, path, entryName, outputPath);
  }
}

async function appendPath(input: ZipInput, path: string, name: string): Promise<boolean> {
  const info = await lstat(path);
  const data: FileDataInput = {
    name,
    date: info.mtime,
    mode: entryMode(info),
  };
  if (info.isDirectory()) {
    await appendEntry(input.archive, null, { ...data, type: "directory" });
    return true;
  }
  if (info.isSymbolicLink()) {
    const target = await readlink(path);
    const linkname = relative(dirname(path), resolve(dirname(path), target));
    await appendEntry(input.archive, null, { ...data, type: "symlink", linkname });
    return false;
  }
  if (info.isFile()) {
    const stream = createReadStream(path);
    input.streams.add(stream);
    try {
      await appendEntry(input.archive, stream, data);
    } finally {
      input.streams.delete(stream);
      stream.destroy();
    }
  }
  return false;
}

function entryMode(info: Stats): number {
  if (process.platform === "win32") return info.isDirectory() ? 0o755 : info.mode & 0o777;
  return info.mode & 0o7777;
}

function appendEntry(archive: ZipStream, source: ReadStream | null, data: FileDataInput): Promise<void> {
  return new Promise((resolveEntry, reject) => {
    const onError = (error: Error) => reject(error);
    source?.once("error", onError);
    archive.entry(source, data, (error) => {
      source?.off("error", onError);
      if (error) reject(error);
      else resolveEntry();
    });
  });
}
