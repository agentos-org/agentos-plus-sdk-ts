import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { pack, type Pack } from "tar-stream";

export type AgtManifest = {
  bundleId: string;
  version: string;
  architecture: "arm64" | "x64";
  minAgentOsVersion: string;
  [key: string]: unknown;
};

/** 生成 Manifest v1 的 `.agt`（gzip tar，根目录含 app.json + payload/） */
export async function buildAgtPackage(opts: {
  outputPath: string;
  manifest: AgtManifest;
  payloadDir: string;
}): Promise<{ path: string; sizeBytes: number }> {
  const payloadFiles = await listFilesRecursive(opts.payloadDir);
  await mkdir(dirname(opts.outputPath), { recursive: true });

  const archive = pack();
  const writeEntries = async () => {
    try {
      await addFile(archive, "app.json", Buffer.from(JSON.stringify(opts.manifest, null, 2), "utf8"));
      for (const rel of payloadFiles) {
        const name = `payload/${rel.split(sep).join("/")}`;
        await addFile(archive, name, await readFile(join(opts.payloadDir, rel)));
      }
      archive.finalize();
    } catch (error) {
      archive.destroy(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  };
  await Promise.all([
    pipeline(archive, createGzip(), createWriteStream(opts.outputPath)),
    writeEntries(),
  ]);

  const sizeBytes = (await stat(opts.outputPath)).size;
  return { path: opts.outputPath, sizeBytes };
}

function addFile(archive: Pack, name: string, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    archive.entry({ name }, data, (error) => error ? reject(error) : resolve());
  });
}

async function listFilesRecursive(dir: string, base = ""): Promise<string[]> {
  const names = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const ent of names) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      out.push(...(await listFilesRecursive(join(dir, ent.name), rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}
