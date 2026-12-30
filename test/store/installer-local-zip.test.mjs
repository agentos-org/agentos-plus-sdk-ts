import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after, before } from "node:test";
import { zipSync } from "fflate";

import { listZipEntryNames } from "../../dist/publish-kit/store/package/zip-list-entries.js";
import { inspectInstallerArtifact } from "../../dist/publish-kit/store/preflight/installer-local.js";
import { PreflightCollector } from "../../dist/publish-kit/store/preflight/collector.js";

import { zipDirectory, zipPath } from "../../dist/publish-kit/store/package/zip.js";

const samples = fileURLToPath(new URL("../../examples/desktop-demo/fixtures/", import.meta.url));
const fixtures = mkdtempSync(join(tmpdir(), "store-installer-samples-"));
after(() => rmSync(fixtures, { recursive: true, force: true }));
before(async () => {
  await zipDirectory(join(samples, "macos/DemoApp.app"), join(fixtures, "macos-demo.zip"), "DemoApp.app");
  await zipPath(join(samples, "windows/Demo.exe"), join(fixtures, "windows-demo.zip"));
});

test("listZipEntryNames 可读取 macOS 示例 zip（无需系统 unzip）", async () => {
  const names = await listZipEntryNames(join(fixtures, "macos-demo.zip"));
  assert.ok(names.some((n) => n.includes("DemoApp.app/")));
});

test("listZipEntryNames 可读取 Windows 示例 zip", async () => {
  const names = await listZipEntryNames(join(fixtures, "windows-demo.zip"));
  assert.ok(names.some((n) => n.toLowerCase().endsWith(".exe")));
});

test("本地预检：示例 zip 不报 INSTALLER_UNREADABLE", async () => {
  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "MAC", join(fixtures, "macos-demo.zip"));
  const unreadable = collector.issues.filter((i) => i.code === "INSTALLER_UNREADABLE");
  assert.equal(unreadable.length, 0);

  const collectorWin = new PreflightCollector();
  await inspectInstallerArtifact(collectorWin, "WINDOWS", join(fixtures, "windows-demo.zip"));
  assert.equal(
    collectorWin.issues.filter((i) => i.code === "INSTALLER_UNREADABLE").length,
    0,
  );
});

test("仅含 AppleDouble 的 mac zip 报 INSTALLER_MAIN_BINARY_NOT_FOUND", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-appledouble-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zipPath = join(dir, "ZIP-Z4-APPLEDOUBLE-ONLY.zip");
  writeFileSync(
    zipPath,
    Buffer.from(
      zipSync({
        "._Node Counter.app/Contents/MacOS/counter": new TextEncoder().encode("appledouble"),
      }),
    ),
  );

  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "MAC", zipPath);
  assert.ok(
    collector.issues.some((i) => i.code === "INSTALLER_MAIN_BINARY_NOT_FOUND"),
    JSON.stringify(collector.issues),
  );
});

test("真实 .app 与 AppleDouble 并存时 mac zip 仍通过", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-installer-app-ok-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zipPath = join(dir, "macos-with-appledouble.zip");
  writeFileSync(
    zipPath,
    Buffer.from(
      zipSync({
        "Node Counter.app/Contents/MacOS/counter": new TextEncoder().encode("bin"),
        "._Node Counter.app/Contents/MacOS/counter": new TextEncoder().encode("appledouble"),
      }),
    ),
  );

  const collector = new PreflightCollector();
  await inspectInstallerArtifact(collector, "MAC", zipPath);
  assert.equal(
    collector.issues.filter((i) => i.code === "INSTALLER_MAIN_BINARY_NOT_FOUND").length,
    0,
    JSON.stringify(collector.issues),
  );
});