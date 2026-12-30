import assert from "node:assert/strict";
import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import test from "node:test";
import { pack } from "tar-stream";
import { zipSync } from "fflate";

import { inspectInstallerArtifact } from "../../dist/publish-kit/store/preflight/installer-local.js";
import { collectAgtManifestPreflightCodesFromJson } from "../../dist/publish-kit/store/preflight/agt-manifest-preflight.js";
import { PreflightCollector } from "../../dist/publish-kit/store/preflight/collector.js";

const VALID_PROCESS = {
  manifestVersion: 1,
  name: "counter",
  version: "1.0.0",
  bundleId: "com.example.demo",
  appType: "process",
  architecture: "arm64",
  open: { mode: "window", defaultWidth: 960, defaultHeight: 680 },
  run: { type: "process", entry: "server.js", port: 15237, autoStart: false },
  frontend: { entry: "/index.html" },
};

async function buildAgt(outputPath, files, { gzip = true, prefixDot = false } = {}) {
  const archive = pack();
  const output = createWriteStream(outputPath);
  const finished = gzip ? pipeline(archive, createGzip(), output) : pipeline(archive, output);
  for (const [name, content] of Object.entries(files)) {
    archive.entry({ name: prefixDot ? "./" + name : name }, Buffer.from(content));
  }
  archive.finalize();
  await finished;
}

async function inspectAgtCodes(t, manifestOrJson, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-agt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agtPath = join(dir, "pkg.agt");
  const json = typeof manifestOrJson === "string" ? manifestOrJson : JSON.stringify(manifestOrJson);
  await buildAgt(agtPath, { "app.json": json, "payload.txt": "demo" }, options);
  const collector = new PreflightCollector();
  await inspectInstallerArtifact(
    collector,
    options.platform ?? "LINUX",
    agtPath,
    options.bundleId ?? "com.example.demo",
    options.arch ?? "arm64",
  );
  return collector.issues.map((issue) => issue.code);
}

test("合法 process 清单本地预审通过", async (t) => {
  const codes = await inspectAgtCodes(t, VALID_PROCESS);
  assert.deepEqual(codes, []);
});

test("本地预检：./app.json 路径的 .agt 可定位 app.json", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-agt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agtPath = join(dir, "dot-prefix.agt");
  await buildAgt(agtPath, { "app.json": JSON.stringify(VALID_PROCESS), "payload.txt": "demo" }, { prefixDot: true });

  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "LINUX", agtPath, "com.example.demo", "arm64");
  const notFound = collector.issues.filter((i) => i.code === "APP_JSON_NOT_FOUND");
  assert.equal(notFound.length, 0, JSON.stringify(collector.issues));
});

test("安装包校验错误带槽位前缀", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-scope-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agtPath = join(dir, "wrong-arch.agt");
  await buildAgt(agtPath, {
    "app.json": JSON.stringify({ ...VALID_PROCESS, bundleId: "com.other.app", architecture: "arm64" }),
    "payload.txt": "demo",
  });

  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "LINUX", agtPath, "com.example.demo", "x64");
  assert.ok(collector.issues.length > 0);
  for (const issue of collector.issues) {
    assert.match(issue.message, /^AgentOS x64 安装包：/u, issue.message);
  }
});

test("非 gzip 包返回 INSTALLER_UNREADABLE 而不是 APP_JSON_NOT_FOUND", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-plain-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agtPath = join(dir, "plain.agt");
  await buildAgt(agtPath, { "app.json": JSON.stringify(VALID_PROCESS) }, { gzip: false });
  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "LINUX", agtPath, "com.example.demo", "arm64");
  assert.deepEqual(
    collector.issues.map((i) => i.code),
    ["INSTALLER_UNREADABLE"],
  );
});

test("损坏 gzip 返回 INSTALLER_UNREADABLE", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-bad-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agtPath = join(dir, "bad.agt");
  writeFileSync(agtPath, Buffer.from([0x1f, 0x8b, 0x00, 0x01, 0x02]));
  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "LINUX", agtPath, "com.example.demo", "arm64");
  assert.deepEqual(
    collector.issues.map((i) => i.code),
    ["INSTALLER_UNREADABLE"],
  );
});

test("缺少 app.json 返回 APP_JSON_NOT_FOUND", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-missing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agtPath = join(dir, "missing.agt");
  await buildAgt(agtPath, { "payload.txt": "demo" });
  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "LINUX", agtPath, "com.example.demo", "arm64");
  assert.deepEqual(
    collector.issues.map((i) => i.code),
    ["APP_JSON_NOT_FOUND"],
  );
});

test("非法 JSON 返回 INSTALLER_APP_JSON_MALFORMED", async (t) => {
  const codes = await inspectAgtCodes(t, "{not-json");
  assert.deepEqual(codes, ["INSTALLER_APP_JSON_MALFORMED"]);
});

test("重复 JSON 键返回 INSTALLER_APP_JSON_DUPLICATE_KEY", async (t) => {
  const json = JSON.stringify(VALID_PROCESS).replace(
    '"name":"counter"',
    '"name":"counter","name":"other"',
  );
  const codes = await inspectAgtCodes(t, json);
  assert.deepEqual(codes, ["INSTALLER_APP_JSON_DUPLICATE_KEY"]);
});

test("manifestVersion 1.0 视为非法整数", () => {
  const json = JSON.stringify(VALID_PROCESS).replace('"manifestVersion":1', '"manifestVersion":1.0');
  const codes = collectAgtManifestPreflightCodesFromJson(json, {
    expectedBundleId: "com.example.demo",
    expectedArch: "arm64",
    platformSlot: "LINUX_ARM64",
  });
  assert.ok(codes.includes("INSTALLER_MANIFEST_VERSION_INVALID"), JSON.stringify(codes));
});

test("非法 bundleId 报 INVALID 而不是 MISMATCH", async (t) => {
  const codes = await inspectAgtCodes(t, { ...VALID_PROCESS, bundleId: "not a bundle" });
  assert.ok(codes.includes("INSTALLER_BUNDLE_ID_INVALID"));
  assert.equal(codes.includes("INSTALLER_BUNDLE_ID_MISMATCH"), false);
});

test("缺 kind/name 等身份字段返回对应 S3 码", async (t) => {
  const codes = await inspectAgtCodes(t, {
    ...VALID_PROCESS,
    kind: "shortcut",
    name: 1,
  });
  assert.ok(codes.includes("INSTALLER_KIND_INVALID"));
  assert.ok(codes.includes("INSTALLER_NAME_INVALID"));
});

test("process 架构与槽位不一致返回 ARCH_MISMATCH", async (t) => {
  const codes = await inspectAgtCodes(t, VALID_PROCESS, { arch: "x64" });
  assert.ok(codes.includes("INSTALLER_ARCH_MISMATCH"));
});

test("url 包声明 run 返回 URL_FORBIDS_RUN", async (t) => {
  const codes = await inspectAgtCodes(t, {
    manifestVersion: 1,
    name: "docs",
    version: "1.0.0",
    bundleId: "com.example.demo",
    appType: "url",
    architecture: "any",
    open: { mode: "window", url: "https://docs.example.com" },
    run: { type: "process", entry: "server.js", port: 1 },
  });
  assert.ok(codes.includes("INSTALLER_URL_FORBIDS_RUN"));
});

test("process 缺 frontend 返回 PROCESS_FRONTEND_REQUIRED", async (t) => {
  const { frontend, ...rest } = VALID_PROCESS;
  void frontend;
  const codes = await inspectAgtCodes(t, rest);
  assert.ok(codes.includes("INSTALLER_PROCESS_FRONTEND_REQUIRED"));
});

test("Linux 槽位上传 zip 返回 MAIN_BINARY_NOT_FOUND", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-linux-zip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zipPath = join(dir, "linux.zip");
  writeFileSync(zipPath, Buffer.from(zipSync({ "readme.txt": new TextEncoder().encode("hi") })));
  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "LINUX", zipPath, "com.example.demo", "arm64");
  assert.ok(collector.issues.some((i) => i.code === "INSTALLER_MAIN_BINARY_NOT_FOUND"));
});
