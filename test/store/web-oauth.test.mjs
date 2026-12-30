import assert from "node:assert/strict";
import test from "node:test";
import {
  WebOAuthApi,
  normalizeConfigureWebOAuthInput,
  isValidSingleHttpUrl,
} from "../../dist/publish-kit/store/api/web-oauth.js";

test("normalizeConfigureWebOAuthInput joins callback array for API", () => {
  const out = normalizeConfigureWebOAuthInput({
    callbackUrl: [" https://a.example/cb ", "https://b.example/cb2", ""],
    logoutNotifyUrl: "https://a.example/logout",
  });
  assert.equal(out.callbackUrl, "https://a.example/cb,https://b.example/cb2");
  assert.equal(out.logoutNotifyUrl, "https://a.example/logout");
});

test("normalizeConfigureWebOAuthInput rejects invalid callback", () => {
  assert.throws(
    () => normalizeConfigureWebOAuthInput({ callbackUrl: ["not-a-url"] }),
    (err) => err.code === "WEB_CALLBACK_INVALID",
  );
});

test("isValidSingleHttpUrl rejects comma in single url", () => {
  assert.equal(isValidSingleHttpUrl("https://a.com,https://b.com"), false);
});
function createBackend({ existingSecret = null, failCallbacks = 0 } = {}) {
  const state = {
    secret: existingSecret,
    calls: [],
    failCallbacks,
    generated: 0,
    syncedSecret: null,
  };
  const http = {
    async fetchApi(path, init) {
      state.calls.push({ path, method: init.method, body: init.body });
      if (path.endsWith("/oauth-secret/reset")) {
        state.secret = `secret-${++state.generated}`;
        return { appSecret: state.secret, created: true };
      }
      if (path.endsWith("/oauth-secret")) {
        if (state.secret) return { appSecret: null, created: false };
        state.secret = `secret-${++state.generated}`;
        return { appSecret: state.secret, created: true };
      }
      if (path.endsWith("/callback")) {
        if (state.failCallbacks > 0) {
          state.failCallbacks--;
          throw new Error("callback sync failed");
        }
        if (!state.secret) state.secret = `secret-${++state.generated}`;
        state.syncedSecret = state.secret;
        return undefined;
      }
      throw new Error(`Unexpected path: ${path}`);
    },
  };
  return { state, api: new WebOAuthApi(http) };
}

const oauthInput = {
  callbackUrl: ["https://a.example/cb"],
  logoutNotifyUrl: "https://a.example/logout",
};

test("configure returns the initial secret and syncs it with the callback", async () => {
  const { state, api } = createBackend();
  const result = await api.configure("123", oauthInput);
  assert.deepEqual(result, {
    clientId: "123",
    clientSecret: "secret-1",
    callbackUrl: "https://a.example/cb",
    logoutNotifyUrl: "https://a.example/logout",
  });
  assert.equal(state.syncedSecret, result.clientSecret);
  assert.deepEqual(
    state.calls.map((call) => `${call.method} ${call.path}`),
    [
      "POST /dev/apps/123/platforms/WEB/oauth-secret",
      "PUT /dev/apps/123/platforms/WEB/callback",
    ],
  );
});

test("configure updates callback and preserves an existing secret", async () => {
  const { state, api } = createBackend({ existingSecret: "existing" });
  await assert.rejects(api.configure("123", oauthInput), {
    code: "WEB_OAUTH_SECRET_ALREADY_EXISTS",
  });
  assert.equal(state.syncedSecret, "existing");
  const rotated = await api.rotateSecret("123");
  assert.equal(rotated.clientSecret, state.secret);
  assert.notEqual(rotated.clientSecret, "existing");
});

test("configure retry returns the secret created before a callback failure", async () => {
  const { state, api } = createBackend({ failCallbacks: 1 });
  await assert.rejects(api.configure("123", oauthInput), /callback sync failed/);
  const result = await api.configure("123", oauthInput);
  assert.equal(result.clientSecret, "secret-1");
  assert.equal(state.generated, 1);
  assert.equal(state.syncedSecret, result.clientSecret);
  await assert.rejects(api.configure("123", oauthInput), {
    code: "WEB_OAUTH_SECRET_ALREADY_EXISTS",
  });
});

test("rotating a secret discards a pending secret from a failed configuration", async () => {
  const { api } = createBackend({ failCallbacks: 1 });
  await assert.rejects(api.configure("123", oauthInput), /callback sync failed/);
  await api.rotateSecret("123");
  await assert.rejects(api.configure("123", oauthInput), {
    code: "WEB_OAUTH_SECRET_ALREADY_EXISTS",
  });
});

test("configure does not send requests for invalid callback input", async () => {
  const { state, api } = createBackend();
  await assert.rejects(api.configure("123", { callbackUrl: ["invalid"] }), {
    code: "WEB_CALLBACK_INVALID",
  });
  assert.equal(state.calls.length, 0);
});

test("updateCallback updates and clears logout URL while preserving existing secret", async () => {
  const { state, api } = createBackend({ existingSecret: "existing" });
  const result = await api.updateCallback("123", {
    callbackUrl: [" https://a.example/cb ", "https://b.example/cb"],
    logoutNotifyUrl: " https://a.example/logout ",
  });
  assert.deepEqual(result, {
    callbackUrl: "https://a.example/cb,https://b.example/cb",
    logoutNotifyUrl: "https://a.example/logout",
  });

  const cleared = await api.updateCallback("123", { callbackUrl: ["https://a.example/new"] });
  assert.deepEqual(cleared, { callbackUrl: "https://a.example/new" });
  assert.deepEqual(state.calls, [
    {
      path: "/dev/apps/123/platforms/WEB/callback",
      method: "PUT",
      body: {
        callbackUrl: "https://a.example/cb,https://b.example/cb",
        logoutNotifyUrl: "https://a.example/logout",
      },
    },
    {
      path: "/dev/apps/123/platforms/WEB/callback",
      method: "PUT",
      body: { callbackUrl: "https://a.example/new", logoutNotifyUrl: null },
    },
  ]);
  assert.equal(state.secret, "existing");
  assert.equal(state.generated, 0);
});

test("updateCallback rejects invalid input and propagates backend errors", async () => {
  const { state, api } = createBackend({ existingSecret: "existing", failCallbacks: 1 });
  await assert.rejects(api.updateCallback("", oauthInput), /应用 ID 不能为空/);
  await assert.rejects(api.updateCallback("123", { callbackUrl: [] }), {
    code: "WEB_CALLBACK_REQUIRED",
  });
  await assert.rejects(
    api.updateCallback("123", { callbackUrl: ["https://a.example/cb"], logoutNotifyUrl: "invalid" }),
    { code: "WEB_LOGOUT_NOTIFY_INVALID" },
  );
  assert.equal(state.calls.length, 0);
  await assert.rejects(api.updateCallback("123", oauthInput), /callback sync failed/);
  assert.equal(state.secret, "existing");
});
