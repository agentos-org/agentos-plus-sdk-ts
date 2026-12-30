import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unzipSync } from "fflate";

import { zipDirectory, zipPath } from "../../dist/publish-kit/store/package/zip.js";

async function makeTempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "agentos-zip-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function unixModes(bytes) {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.notEqual(eocd, -1);
  const count = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16);
  const modes = new Map();
  for (let index = 0; index < count; index++) {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    modes.set(name, bytes.readUInt32LE(offset + 38) >>> 16);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return modes;
}

test("directory ZIP preserves nested files, hidden files, empty directories and executable modes", async (t) => {
  const dir = await makeTempDir(t);
  const source = join(dir, "Demo.app");
  await mkdir(join(source, "Contents", "MacOS"), { recursive: true });
  await mkdir(join(source, "Contents", "Empty"), { recursive: true });
  const executable = join(source, "Contents", "MacOS", "demo");
  const data = Buffer.alloc(256 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  await writeFile(executable, data);
  await chmod(executable, 0o755);
  await writeFile(join(source, ".hidden"), "hidden");
  await mkdir(join(source, "目录"));
  await writeFile(join(source, "目录", "文件.txt"), "unicode");

  const output = join(dir, "app.zip");
  const result = await zipDirectory(source, output, "Demo.app");
  assert.equal(result.path, output);
  assert.equal(result.sizeBytes, (await stat(output)).size);
  const bytes = await readFile(output);
  const files = unzipSync(bytes);
  assert.deepEqual(Buffer.from(files["Demo.app/Contents/MacOS/demo"]), data);
  assert.equal(Buffer.from(files["Demo.app/.hidden"]).toString(), "hidden");
  assert.equal(Buffer.from(files["Demo.app/目录/文件.txt"]).toString(), "unicode");
  assert.ok(files["Demo.app/Contents/Empty/"]);
  if (process.platform !== "win32") {
    const modes = unixModes(bytes);
    assert.equal(modes.get("Demo.app/Contents/MacOS/demo") & 0o177777, 0o100755);
    assert.equal(modes.get("Demo.app/Contents/Empty/") & 0o170000, 0o040000);
  }
});

test("directory ZIP stores symbolic links without following them", async (t) => {
  const dir = await makeTempDir(t);
  const source = join(dir, "Demo.app");
  await mkdir(join(source, "Contents", "MacOS"), { recursive: true });
  await writeFile(join(source, "Contents", "MacOS", "demo"), "executable");
  try {
    await symlink("MacOS/demo", join(source, "Contents", "link"));
    await symlink("MacOS", join(source, "Contents", "linked-dir"), "dir");
  } catch (error) {
    if (process.platform === "win32" && ["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
      t.skip("creating symlinks requires privileges on this Windows host");
      return;
    }
    throw error;
  }
  const output = join(dir, "app.zip");
  await zipDirectory(source, output, "Demo.app");
  const bytes = await readFile(output);
  const files = unzipSync(bytes);
  assert.equal(Buffer.from(files["Demo.app/Contents/link"]).toString(), "MacOS/demo");
  assert.equal(Buffer.from(files["Demo.app/Contents/linked-dir"]).toString(), "MacOS");
  assert.equal(files["Demo.app/Contents/linked-dir/demo"], undefined);
  assert.equal(unixModes(bytes).get("Demo.app/Contents/link") & 0o170000, 0o120000);
  assert.equal(unixModes(bytes).get("Demo.app/Contents/linked-dir") & 0o170000, 0o120000);
});

test("single-file ZIP stores the file under its basename", async (t) => {
  const dir = await makeTempDir(t);
  const input = join(dir, "setup.exe");
  const output = join(dir, "setup.zip");
  await writeFile(input, Buffer.from([0x4d, 0x5a, 0x00, 0x01]));
  await zipPath(input, output);
  const files = unzipSync(await readFile(output));
  assert.deepEqual(Object.keys(files), ["setup.exe"]);
  assert.deepEqual(Buffer.from(files["setup.exe"]), Buffer.from([0x4d, 0x5a, 0x00, 0x01]));
});

test("ZIP output inside the input directory is not included in itself", async (t) => {
  const dir = await makeTempDir(t);
  await writeFile(join(dir, "file.txt"), "source");
  const output = join(dir, "out.zip");
  await zipDirectory(dir, output);
  const files = unzipSync(await readFile(output));
  assert.deepEqual(Object.keys(files), ["file.txt"]);
});

test("source and output errors are reported without overwriting the source", async (t) => {
  const dir = await makeTempDir(t);
  const input = join(dir, "setup.exe");
  await writeFile(input, "original");
  await assert.rejects(zipPath(input, input), /output must differ/);
  assert.equal(await readFile(input, "utf8"), "original");
  await assert.rejects(zipPath(join(dir, "missing.exe"), join(dir, "missing.zip")), { code: "ENOENT" });
  await assert.rejects(zipDirectory(join(dir, "missing"), join(dir, "missing-dir.zip")), { code: "ENOENT" });
  await assert.rejects(zipPath(input, dir));
});

test("file read failures reject the archive operation", { timeout: 5000 }, async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("POSIX file permissions are required for this test");
    return;
  }
  const dir = await makeTempDir(t);
  const input = join(dir, "unreadable.exe");
  await writeFile(input, "private");
  await chmod(input, 0);
  await assert.rejects(zipPath(input, join(dir, "out.zip")), { code: "EACCES" });
});
