import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SCREENSHOT_MAX_COUNT, collectPreflightIssues } from "../../dist/publish-kit/store/preflight/index.js";

function makeShots(dir, count, prefix = "shot") {
  return Array.from({ length: count }, (_, i) => {
    const p = join(dir, `${prefix}-${i}.png`);
    writeFileSync(p, Buffer.alloc(64));
    return p;
  });
}

function reuseRefs(count) {
  return Array.from({ length: count }, (_, i) => `store-object-key:1001/2002/shot-${i}.png`);
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-preflight-shots-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "icon.png"), Buffer.alloc(8));
  const web = (extra = {}) => ({
    platform: "WEB",
    version: "1.0.0",
    supportedLanguages: "English",
    deployUrl: "https://example.com/app",
    ...extra,
  });
  const base = {
    isFirstRelease: true,
    bundleIdSuffix: "myapp",
    bundleIdPrefix: "com.example",
    bundleId: "com.example.myapp",
    identity: {
      name: "Demo",
      categoryId: 1,
      englishDescription: "Desc",
      iconPath: join(dir, "icon.png"),
    },
  };
  return { dir, web, base };
}

const shotIssues = (issues) => issues.filter((i) => i.field === "screenshots");

test("截图数量上限为 5 张", () => {
  assert.equal(SCREENSHOT_MAX_COUNT, 5);
});

test("共用截图：5 张通过，6 张对每个平台分别报错", async (t) => {
  const { dir, web, base } = setup(t);
  const ok = await collectPreflightIssues({ ...base, submissions: [web()], screenshotPaths: makeShots(dir, 5) });
  assert.equal(shotIssues(ok).length, 0);

  const bad = await collectPreflightIssues({
    ...base,
    submissions: [web(), web({ platform: "MAC", deployUrl: undefined })],
    screenshotPaths: makeShots(dir, 6),
  });
  const countIssues = shotIssues(bad).filter((i) => /最多上传 5 张/.test(i.message));
  assert.deepEqual(countIssues.map((i) => i.platform).sort(), ["MAC", "WEB"]);
});

test("每个平台各自 5 张：总数超过 5 也通过", async (t) => {
  const { dir, web, base } = setup(t);
  const issues = await collectPreflightIssues({
    ...base,
    submissions: [
      web({ screenshotPaths: makeShots(dir, 5, "web") }),
      web({ platform: "MAC", deployUrl: undefined, screenshotPaths: makeShots(dir, 5, "mac") }),
    ],
  });
  assert.equal(shotIssues(issues).filter((i) => /最多上传/.test(i.message)).length, 0);
});

test("平台自带截图超限只影响该平台，且优先于共用截图", async (t) => {
  const { dir, web, base } = setup(t);
  const issues = await collectPreflightIssues({
    ...base,
    screenshotPaths: makeShots(dir, 2),
    submissions: [web(), web({ platform: "MAC", deployUrl: undefined, screenshotPaths: makeShots(dir, 6, "mac") })],
  });
  const over = shotIssues(issues).filter((i) => /最多上传/.test(i.message));
  assert.equal(over.length, 1);
  assert.equal(over[0].platform, "MAC");
});

test("复用的商店截图也计入数量", async (t) => {
  const { dir, web, base } = setup(t);
  const [local] = makeShots(dir, 1);

  const ok = await collectPreflightIssues({
    ...base,
    submissions: [web({ screenshotPaths: [...reuseRefs(4), local] })],
  });
  assert.equal(shotIssues(ok).length, 0);

  const onlyReuse = await collectPreflightIssues({
    ...base,
    submissions: [web({ screenshotPaths: reuseRefs(6) })],
  });
  assert.equal(shotIssues(onlyReuse).filter((i) => /最多上传 5 张/.test(i.message)).length, 1);

  const mixed = await collectPreflightIssues({
    ...base,
    submissions: [web({ screenshotPaths: [...reuseRefs(5), local] })],
  });
  assert.equal(shotIssues(mixed).filter((i) => /最多上传 5 张/.test(i.message)).length, 1);
});

test("某平台没有截图时仅该平台报错", async (t) => {
  const { dir, web, base } = setup(t);
  const issues = await collectPreflightIssues({
    ...base,
    submissions: [web({ screenshotPaths: makeShots(dir, 1) }), web({ platform: "MAC", deployUrl: undefined, screenshotPaths: [] })],
  });
  const missing = shotIssues(issues).filter((i) => /至少上传一张/.test(i.message));
  assert.equal(missing.length, 1);
  assert.equal(missing[0].platform, "MAC");
});
