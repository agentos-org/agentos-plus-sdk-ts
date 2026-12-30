import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  classifyPublishAssetRef,
  normalizeReusedObjectKey,
  storeObjectKeyRef,
  STORE_OBJECT_KEY_REF_PREFIX,
} from "agentos-plus-sdk-ts/publish/store";

test("normalizeReusedObjectKey strips /files/ prefix and URLs", () => {
  assert.equal(
    normalizeReusedObjectKey("https://example.com/agent-store/files/12/34/icon.png"),
    "12/34/icon.png",
  );
  assert.equal(normalizeReusedObjectKey("/files/99/88/shot.png"), "99/88/shot.png");
});

test("classifyPublishAssetRef reuses explicit store-object-key refs without local IO", async () => {
  const key = "2115/34/icon.png";
  const ref = await classifyPublishAssetRef(storeObjectKeyRef(key));
  assert.equal(ref.kind, "reuse");
  assert.equal(ref.objectKey, key);
});

test("classifyPublishAssetRef treats persisted key as reuse when not a local file", async () => {
  const ref = await classifyPublishAssetRef("1001/2002/screenshot-1.png");
  assert.equal(ref.kind, "reuse");
  assert.equal(ref.objectKey, "1001/2002/screenshot-1.png");
});

test("classifyPublishAssetRef uploads local screenshot paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "publish-asset-ref-"));
  const shot = join(dir, "a.png");
  await writeFile(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const ref = await classifyPublishAssetRef(shot);
  assert.equal(ref.kind, "local");
  assert.equal(ref.path, shot);
});

test("STORE_OBJECT_KEY_REF_PREFIX is stable", () => {
  assert.equal(STORE_OBJECT_KEY_REF_PREFIX, "store-object-key:");
});