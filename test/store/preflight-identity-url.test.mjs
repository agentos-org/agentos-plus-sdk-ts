import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { collectPreflightIssues } from "../../dist/publish-kit/store/preflight/index.js";
import {
  IDENTITY_URL_MAX_LENGTH,
  isValidHttpUrl,
  validateOptionalIdentityHttpUrl,
} from "../../dist/publish-kit/store/preflight/identity-url.js";

test("validateOptionalIdentityHttpUrl：留空通过", () => {
  assert.equal(validateOptionalIdentityHttpUrl(undefined).ok, true);
  assert.equal(validateOptionalIdentityHttpUrl("   ").ok, true);
});

test("isValidHttpUrl：与 Web 表单一致接受 http(s) 且含 hostname", () => {
  assert.equal(isValidHttpUrl("https://example.com"), true);
  assert.equal(isValidHttpUrl("http://example.com/path"), true);
  assert.equal(isValidHttpUrl("ftp://example.com"), false);
  assert.equal(isValidHttpUrl("not-a-url"), false);
  assert.equal(isValidHttpUrl("example.com"), false);
});

test("validateOptionalIdentityHttpUrl：超长与非法格式", () => {
  const tooLong = `https://${"a".repeat(IDENTITY_URL_MAX_LENGTH)}.com`;
  assert.equal(validateOptionalIdentityHttpUrl(tooLong).ok, false);
  const bad = validateOptionalIdentityHttpUrl("mailto:support@example.com");
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.match(bad.message, /http/);
  }
});

test("collectPreflightIssues：填写官网/隐私 URL 时纳入预检", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), ".tmp-preflight-url-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const screenshotPath = join(dir, "shot.png");
  writeFileSync(screenshotPath, Buffer.alloc(64));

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
      websiteUrl: "bad-url",
      privacyUrl: "https://example.com/privacy",
    },
    submissions: [
      {
        platform: "WEB",
        version: "1.0.0",
        supportedLanguages: "English",
        deployUrl: "https://example.com/app",
      },
    ],
    screenshotPaths: [screenshotPath],
  };
  writeFileSync(join(dir, "icon.png"), Buffer.alloc(8));

  const issues = await collectPreflightIssues(base);
  const websiteIssue = issues.find((item) => item.field === "websiteUrl");
  assert.ok(websiteIssue, "应报告官网 URL 无效");
  assert.match(websiteIssue.message, /^官网 URL：/);
  assert.equal(issues.some((item) => item.field === "privacyUrl"), false);

  const okIssues = await collectPreflightIssues({
    ...base,
    identity: {
      ...base.identity,
      websiteUrl: "https://example.com",
    },
  });
  assert.equal(
    okIssues.some((item) => item.field === "websiteUrl" || item.field === "privacyUrl"),
    false,
  );
});