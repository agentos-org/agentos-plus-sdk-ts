import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { collectPreflightIssues } from "../../dist/publish-kit/store/preflight/index.js";

function linuxBase(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-preflight-linux-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const screenshotPath = join(dir, "shot.png");
  const iconPath = join(dir, "icon.png");
  writeFileSync(screenshotPath, Buffer.alloc(64));
  writeFileSync(iconPath, Buffer.alloc(8));
  const arm64 = join(dir, "demo-arm64.agt");
  const x64 = join(dir, "demo-x64.agt");
  writeFileSync(arm64, Buffer.alloc(32));
  writeFileSync(x64, Buffer.alloc(32));

  return {
    bundleIdSuffix: "linuxapp",
    bundleIdPrefix: "com.example",
    bundleId: "com.example.linuxapp",
    isFirstRelease: true,
    identity: {
      name: "Linux Demo",
      categoryId: 1,
      englishDescription: "Desc",
      iconPath,
    },
    screenshotPaths: [screenshotPath],
    ...overrides,
    _paths: { arm64, x64 },
  };
}

test("AgentOS：仅 x64 安装包可通过「至少一个架构」预检", async (t) => {
  const base = linuxBase(t);
  const issues = await collectPreflightIssues({
    ...base,
    submissions: [
      {
        platform: "LINUX",
        version: "1.0.0",
        supportedLanguages: "English",
        minSupportedOsVersion: "4.0.2",
        installerPath: base._paths.x64,
        linuxSlot: "x64",
      },
    ],
  });
  const installerIssues = issues.filter((item) => item.field === "installer");
  assert.equal(
    installerIssues.some((item) => item.message.includes("请至少上传一个 AgentOS")),
    false,
    `不应要求 arm64 必传，issues=${JSON.stringify(installerIssues)}`,
  );
});

test("AgentOS：arm64 与 x64 均未上传时报至少一个架构", async (t) => {
  const base = linuxBase(t);
  const issues = await collectPreflightIssues({
    ...base,
    submissions: [
      {
        platform: "LINUX",
        version: "1.0.0",
        supportedLanguages: "English",
        minSupportedOsVersion: "4.0.2",
      },
    ],
  });
  assert.ok(
    issues.some((item) => item.message.includes("请至少上传一个 AgentOS 架构安装包")),
  );
});