import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { collectPreflightIssues } from "../../dist/publish-kit/store/preflight/index.js";
import { appNamesEqualForLock } from "../../dist/publish-kit/store/preflight/identity-compare.js";
import { buildAppPreflightStateFromDeveloperApp } from "../../dist/publish-kit/store/preflight/app-state.js";

const published = {
  name: "My App",
  bundleId: "com.example.myapp",
};

function baseNonFirstInput(t, overrides = {}) {
  // 临时目录建在系统临时区，避免污染源码树；测试结束自动清理
  const dir = mkdtempSync(join(tmpdir(), ".tmp-preflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const screenshotPath = join(dir, "shot.png");
  writeFileSync(screenshotPath, Buffer.alloc(64));

  return {
    isFirstRelease: false,
    bundleId: "com.example.myapp",
    appState: {
      hasPublishedIdentity: true,
      hasIconOnStore: true,
      publishedIdentity: published,
      platformHasLockedVersion: { WEB: true },
      latestLockedVersionByPlatform: { WEB: "1.0.0" },
    },
    identity: {
      name: "My App",
      categoryId: 3,
      englishDescription: "Updated English desc",
      chineseAlias: "新别名",
      iconPath: join(dir, "icon.png"),
    },
    submissions: [
      {
        platform: "WEB",
        version: "2.0.0",
        supportedLanguages: "English, 中文",
        releaseNotes: "fix",
        deployUrl: "https://example.com/app",
      },
    ],
    screenshotPaths: [screenshotPath],
    ...overrides,
  };
}

test("非首版允许修改分类、描述与图标路径", async (t) => {
  const input = baseNonFirstInput(t);
  writeFileSync(input.identity.iconPath, Buffer.alloc(8));
  const issues = await collectPreflightIssues(input);
  const blocked = issues.filter((item) =>
    ["appName", "bundleId", "category", "englishDescription", "icon"].includes(item.field ?? ""),
  );
  assert.equal(blocked.length, 0);
});

test("非首版禁止修改应用名称", async (t) => {
  const issues = await collectPreflightIssues(
    baseNonFirstInput(t, {
      identity: {
        name: "Renamed",
        categoryId: 2,
        englishDescription: "English desc",
      },
    }),
  );
  assert.ok(issues.some((item) => item.message?.includes("不能修改应用名称")));
});

test("名称比对忽略仅空格差异", () => {
  assert.equal(appNamesEqualForLock("SDK测试应用 111", "SDK测试应用111"), true);
  assert.equal(appNamesEqualForLock("My App", "MyApp"), false);
});

test("非首版在仅空格差异时不拦截名称", async (t) => {
  const input = baseNonFirstInput(t, {
    appState: {
      hasPublishedIdentity: true,
      hasIconOnStore: true,
      publishedIdentity: { name: "SDK测试应用 111", bundleId: "com.example.myapp" },
      platformHasLockedVersion: { WEB: true },
      latestLockedVersionByPlatform: { WEB: "1.0.0" },
    },
    identity: {
      name: "SDK测试应用111",
      categoryId: 3,
      englishDescription: "Updated English desc",
    },
  });
  const issues = await collectPreflightIssues(input);
  assert.equal(issues.filter((item) => item.field === "appName").length, 0);
});

test("非首版禁止修改 Bundle ID", async (t) => {
  const issues = await collectPreflightIssues(
    baseNonFirstInput(t, {
      bundleId: "com.example.other",
    }),
  );
  assert.ok(issues.some((item) => item.message === "应用已发布，不能修改 Bundle ID"));
});
test("应用版本第三段按小数位比较，1.0.8 大于 1.0.76637", async (t) => {
  const state = buildAppPreflightStateFromDeveloperApp(
    {
      versions: [
        { platform: "WEB", version: "1.0.76637", reviewStatus: "PUBLISHED" },
        { platform: "WEB", version: "1.0.8", reviewStatus: "PUBLISHED" },
        { platform: "WEB", version: "1.0.79", reviewStatus: "PUBLISHED" },
      ],
    },
    ["WEB"],
  );
  assert.equal(state.latestLockedVersionByPlatform.WEB, "1.0.8");

  const check = async (latest, version) => {
    const input = baseNonFirstInput(t);
    input.appState.latestLockedVersionByPlatform.WEB = latest;
    input.submissions[0].version = version;
    const issues = await collectPreflightIssues(input);
    return issues.filter((item) => item.field === "version").map((item) => item.code);
  };

  assert.deepEqual(await check("1.0.76637", "1.0.8"), []);
  assert.deepEqual(await check("1.0.8", "1.0.76637"), ["VERSION_TOO_LOW"]);
  assert.deepEqual(await check("1.0.8", "1.0.8"), ["VERSION_TOO_LOW"]);
  assert.deepEqual(await check("1.0.8", "1.0.81"), []);
  assert.deepEqual(await check("1.0.0", "1.0.1"), []);
  assert.deepEqual(await check("1.2.9", "1.10.0"), []);
  assert.deepEqual(await check("1.10.0", "1.2.9"), ["VERSION_TOO_LOW"]);
  assert.deepEqual(await check("1.10.9", "2.0.0"), []);
});
