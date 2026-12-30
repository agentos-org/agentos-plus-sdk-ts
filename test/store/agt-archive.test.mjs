import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import test from "node:test";

import { buildAgtPackage } from "../../dist/publish-kit/store/package/agt.js";
import { APP_JSON_MAX_BYTES, readAgtAppJson } from "../../dist/publish-kit/store/preflight/agt-archive.js";

// Create ustar fixtures independently of the library used by the SDK.
function tarHeader(name, size, type = "0") {
  const header = Buffer.alloc(512);
  assert.ok(Buffer.byteLength(name) <= 100);
  header.write(name, 0, 100, "utf8");
  const octal = (value, offset, length) => {
    header.write(value.toString(8).padStart(length - 1, "0") + "\0", offset, length, "ascii");
  };
  octal(0o644, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

function makeTar(entries) {
  const chunks = [];
  for (const { name, content = "", type = "0" } of entries) {
    const bytes = Buffer.from(content);
    chunks.push(tarHeader(name, bytes.length, type), bytes);
    chunks.push(Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}

function paxRecord(key, value) {
  const body = key + "=" + value + "\n";
  let length = Buffer.byteLength(body) + 2;
  while (length !== Buffer.byteLength(String(length) + " " + body)) {
    length = Buffer.byteLength(String(length) + " " + body);
  }
  return String(length) + " " + body;
}

async function fixture(t, entries) {
  const dir = await mkdtemp(join(tmpdir(), "agentos-agt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "fixture.agt");
  await writeFile(path, gzipSync(makeTar(entries)));
  return path;
}

function readUstarFiles(bytes) {
  const files = new Map();
  for (let offset = 0; offset + 512 <= bytes.length;) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").split("\0", 1)[0];
    const size = Number.parseInt(header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim(), 8);
    assert.equal(header.subarray(257, 262).toString("ascii"), "ustar");
    assert.ok(Number.isSafeInteger(size));
    offset += 512;
    files.set(name, bytes.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}

test("AgentOS archive contains a manifest and nested payload readable as ustar", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-agt-package-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const payloadDir = join(dir, "input");
  await mkdir(join(payloadDir, "nested"), { recursive: true });
  await writeFile(join(payloadDir, "nested", "app.js"), "console.log('hello')\n");
  const largePayload = Buffer.alloc(256 * 1024);
  for (let i = 0; i < largePayload.length; i++) largePayload[i] = i % 251;
  await writeFile(join(payloadDir, "nested", "large.bin"), largePayload);
  const manifest = {
    bundleId: "com.example.demo",
    version: "1.0.0",
    architecture: "arm64",
    minAgentOsVersion: "1.0.0",
  };
  const outputPath = join(dir, "out", "app.agt");
  const result = await buildAgtPackage({ outputPath, manifest, payloadDir });
  assert.equal(result.path, outputPath);
  assert.equal(result.sizeBytes, (await stat(outputPath)).size);
  const files = readUstarFiles(gunzipSync(await readFile(outputPath)));
  assert.deepEqual(JSON.parse(files.get("app.json").toString("utf8")), manifest);
  assert.equal(files.get("payload/nested/app.js").toString("utf8"), "console.log('hello')\n");
  assert.deepEqual(files.get("payload/nested/large.bin"), largePayload);
  assert.deepEqual(await readAgtAppJson(outputPath), { ok: true, appJsonText: JSON.stringify(manifest, null, 2) });
});

test("reads a manifest from an independently constructed ustar archive", async (t) => {
  const path = await fixture(t, [
    { name: "payload/readme.txt", content: "demo" },
    { name: "./app.json", content: '{"name":"demo"}' },
  ]);
  assert.deepEqual(await readAgtAppJson(path), { ok: true, appJsonText: '{"name":"demo"}' });
});

test("rejects unsafe files and directories before the manifest", async (t) => {
  for (const [name, type] of [
    ["../escape", "0"],
    ["/absolute", "0"],
    ["\\\\server\\share", "0"],
    ["C:\\escape", "0"],
    ["../unsafe-dir/", "5"],
  ]) {
    const path = await fixture(t, [{ name, type }, { name: "app.json", content: "{}" }]);
    assert.deepEqual(await readAgtAppJson(path), { ok: false, code: "INSTALLER_AGT_UNSAFE_PATH" }, name);
  }
});

test("checks the effective PAX path and rejects NUL bytes in extended headers", async (t) => {
  for (const [value, code] of [
    ["../escape", "INSTALLER_AGT_UNSAFE_PATH"],
    ["safe\0hidden", "INSTALLER_UNREADABLE"],
    ["safe\npath=../escape", "INSTALLER_AGT_UNSAFE_PATH"],
  ]) {
    const path = await fixture(t, [
      { name: "PaxHeader", type: "x", content: paxRecord("path", value) },
      { name: "safe.txt", content: "payload" },
      { name: "app.json", content: "{}" },
    ]);
    assert.deepEqual(await readAgtAppJson(path), { ok: false, code }, value);
  }
});

test("rejects oversized, truncated and invalid manifests", async (t) => {
  const large = await fixture(t, [{ name: "app.json", content: Buffer.alloc(APP_JSON_MAX_BYTES + 1, 0x20) }]);
  assert.deepEqual(await readAgtAppJson(large), { ok: false, code: "INSTALLER_UNREADABLE" });

  const dir = await mkdtemp(join(tmpdir(), "agentos-bad-agt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "bad.agt");
  const invalid = makeTar([{ name: "app.json", content: "{}" }]);
  invalid[0] ^= 1;
  await writeFile(path, gzipSync(invalid));
  assert.deepEqual(await readAgtAppJson(path), { ok: false, code: "INSTALLER_UNREADABLE" });

  const truncated = Buffer.concat([tarHeader("app.json", 20), Buffer.from("{}")]);
  await writeFile(path, gzipSync(truncated));
  assert.deepEqual(await readAgtAppJson(path), { ok: false, code: "INSTALLER_UNREADABLE" });

  const invalidUtf8 = await fixture(t, [{ name: "app.json", content: Buffer.from([0xff]) }]);
  assert.deepEqual(await readAgtAppJson(invalidUtf8), { ok: false, code: "INSTALLER_APP_JSON_MALFORMED" });
});

test("propagates output failures while creating an archive", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agentos-agt-output-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const payloadDir = join(dir, "input");
  await mkdir(payloadDir);
  await assert.rejects(buildAgtPackage({
    outputPath: dir,
    payloadDir,
    manifest: {
      bundleId: "com.example.demo",
      version: "1.0.0",
      architecture: "arm64",
      minAgentOsVersion: "1.0.0",
    },
  }));
});
