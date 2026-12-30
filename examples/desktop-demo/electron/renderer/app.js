const $ = (id) => document.getElementById(id);

const statusEl = $("status");
const tokenBox = $("token-box");
const whoamiBox = $("whoami-box");
const appsBox = $("apps-box");
const publishLog = $("publish-log");
const publishResult = $("publish-result");
const serverStatusEl = $("server-status");

let cachedDefaults = null;
/** @type {{ baseUrl: string; clientId: string; redirectUri: string } | null} */
let serverDefaults = null;
let minOsPlatformKey = "";
let categoriesLoaded = false;
/** 所有待审核提交；同一应用的同一平台只保留最新一条 */
/** @type {Array<{ appId: string | number; platform: string; version?: string; platformVersionId: string | number }>} */
let pendingReviewTargets = [];
let reviewPolling = false;
let reviewPollSeq = 0;
const REVIEW_POLL_INTERVAL_MS = 15_000;
let loopbackLoginSeq = 0;

function setStatus(text) {
  statusEl.textContent = text ?? "";
}

function appendPublishLog(line) {
  const stamp = new Date().toLocaleTimeString();
  publishLog.textContent += `[${stamp}] ${line}\n`;
  publishLog.scrollTop = publishLog.scrollHeight;
}

const PLATFORM_LABELS = { MAC: "macOS", WINDOWS: "Windows", LINUX: "AgentOS", WEB: "Web" };

function reviewTargetKey(target) {
  return `${target.appId}:${normalizeDemoPlatform(target.platform)}`;
}

function reviewTargetLabel(target) {
  const code = normalizeDemoPlatform(target.platform);
  const platform = PLATFORM_LABELS[code] ?? (code || String(target.platformVersionId));
  return target.version ? `${platform} ${target.version}` : platform;
}

function updateReviewButtons() {
  const hasPending = pendingReviewTargets.length > 0;
  $("btn-cancel-review").disabled = !hasPending;
  const btn = $("btn-poll-review");
  btn.disabled = !hasPending && !reviewPolling;
  btn.textContent = reviewPolling ? "结束轮询审核结果" : "开始轮询审核结果";
}

function setReviewPolling(active) {
  reviewPolling = active;
  updateReviewButtons();
}

/** 轮询进行中时新增了待审核版本，需重启轮询以把新版本纳入同一批查询 */
function restartReviewPollIfActive() {
  if (reviewPolling && pendingReviewTargets.length > 0) {
    void runReviewPollLoop();
  }
}

function upsertPendingReviewTargets(targets) {
  let added = false;
  for (const target of targets) {
    const normalized = { ...target, platform: normalizeDemoPlatform(target.platform) };
    const key = reviewTargetKey(normalized);
    const index = pendingReviewTargets.findIndex((item) => reviewTargetKey(item) === key);
    if (index >= 0) {
      if (String(pendingReviewTargets[index].platformVersionId) !== String(normalized.platformVersionId)) {
        added = true;
      }
      pendingReviewTargets[index] = normalized;
    } else {
      pendingReviewTargets.push(normalized);
      added = true;
    }
  }
  updateReviewButtons();
  if (added) {
    restartReviewPollIfActive();
  }
}

function removePendingReviewTargets(predicate) {
  pendingReviewTargets = pendingReviewTargets.filter((target) => !predicate(target));
  updateReviewButtons();
}

/** 用商店返回的待审核列表覆盖该应用的本地记录 */
function replacePendingReviewTargetsForApp(appId, targets) {
  const stale = pendingReviewTargets.filter(
    (target) =>
      String(target.appId) === String(appId) &&
      !targets.some((item) => reviewTargetKey(item) === reviewTargetKey(target)),
  );
  if (stale.length > 0) {
    const staleKeys = new Set(stale.map(reviewTargetKey));
    removePendingReviewTargets((target) => staleKeys.has(reviewTargetKey(target)));
  }
  upsertPendingReviewTargets(targets);
}

function reviewOutcomeText(status) {
  switch (status) {
    case "PUBLISHED":
      return "审核已通过";
    case "REJECTED":
      return "审核被驳回";
    case "INVALIDATED":
      return "审核已撤销/失效";
    case "INEXISTENT":
      return "审核记录不存在或无权访问";
    default:
      return `审核状态: ${status || "未知"}`;
  }
}

function applyReviewPollResult(poll, publishResultPayload) {
  if (!poll.ok) {
    if (!poll.canceled) {
      appendPublishLog(`轮询失败: ${poll.message}`);
    }
    return;
  }
  const reviews = poll.reviews ?? (poll.review ? [poll.review] : []);
  const base =
    publishResultPayload != null ? { publish: publishResultPayload, reviews } : { reviews };
  publishResult.textContent = JSON.stringify(base, null, 2);
  if (reviews.some((review) => review.timedOut)) {
    appendPublishLog("部分版本轮询超时，请到开发者控制台查看最新状态");
  }
}

function formatSession(session) {
  if (!session) return "（未登录）";
  return JSON.stringify(session, null, 2);
}

function randomSuffix() {
  return `demo${Date.now().toString(36).slice(-6)}`;
}

function defaultVersion() {
  return "1.0.0";
}

/** @type {string | null} */
let versionContext = null;
let versionManuallyEdited = false;
let versionEditSeq = 0;

$("field-version").addEventListener("input", () => {
  versionManuallyEdited = true;
  versionEditSeq++;
});

function applySuggestedVersion(appId, platform, suggested, editedDuringLoad = false) {
  const context = `${String(appId)}:${platform}`;
  const keepManual =
    versionManuallyEdited &&
    (versionContext === null || versionContext === context || editedDuringLoad);
  versionContext = context;
  if (keepManual) {
    return;
  }
  versionManuallyEdited = false;
  $("field-version").value = suggested || defaultVersion();
}

function readArtifactMode() {
  return "upload";
}

const SCREENSHOT_MAX_COUNT = 5;
const SCREENSHOT_MAX_SIZE_BYTES = 5 * 1024 * 1024;
const STORE_OBJECT_KEY_REF_PREFIX = "store-object-key:";
const STORE_ASSET_REF_PREFIX = "store-asset:";

/** 当前平台（screenshotPlatform）的截图；其它平台的截图存放在 screenshotsByPlatform，互不共用 */
/** @type {Array<{ id: string, path: string, previewUrl: string }>} */
let screenshotEntries = [];
let activeScreenshotIndex = 0;
let screenshotPlatform = "";
/** @type {Record<string, { entries: Array<{ id: string, path: string, previewUrl: string }>, activeIndex: number }>} */
const screenshotsByPlatform = {};
/** 已从商店加载过截图的 `${appId}:${platform}`，避免切换平台时覆盖本地编辑 */
const storeScreenshotsLoaded = new Set();
let storeIconLocked = false;
let platformDraftSeq = 0;

function isStoreAssetRef(path) {
  const value = String(path ?? "");
  return value.startsWith(STORE_OBJECT_KEY_REF_PREFIX) || value.startsWith(STORE_ASSET_REF_PREFIX);
}

function objectKeyFromStoreRef(path) {
  const value = String(path ?? "");
  if (value.startsWith(STORE_OBJECT_KEY_REF_PREFIX)) {
    return value.slice(STORE_OBJECT_KEY_REF_PREFIX.length);
  }
  if (value.startsWith(STORE_ASSET_REF_PREFIX)) {
    return value.slice(STORE_ASSET_REF_PREFIX.length);
  }
  return value;
}

function storeObjectKeyRef(objectKey) {
  return `${STORE_OBJECT_KEY_REF_PREFIX}${objectKey}`;
}

function publicAssetUrl(assetPath) {
  const trimmed = String(assetPath ?? "").trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}


function uniqueId() {
  return `shot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function getScreenshotPaths() {
  return screenshotEntries.map((entry) => entry.path).filter(Boolean);
}

function totalScreenshotPages() {
  return screenshotEntries.length < SCREENSHOT_MAX_COUNT
    ? screenshotEntries.length + 1
    : screenshotEntries.length;
}

function isAddScreenshotPage(index) {
  return screenshotEntries.length < SCREENSHOT_MAX_COUNT && index === screenshotEntries.length;
}

function renderScreenshotGallery() {
  const empty = $("screenshot-empty");
  const gallery = $("screenshot-gallery");
  const clearBtn = $("btn-clear-screenshots");
  const inner = $("screenshot-stage-inner");
  const addSlide = $("screenshot-add-slide");
  const counter = $("screenshot-counter");

  if (screenshotEntries.length === 0) {
    empty.classList.remove("hidden");
    gallery.classList.add("hidden");
    clearBtn.classList.add("hidden");
    return;
  }

  empty.classList.add("hidden");
  gallery.classList.remove("hidden");
  clearBtn.classList.remove("hidden");

  inner.innerHTML = "";
  for (const [index, entry] of screenshotEntries.entries()) {
    const img = document.createElement("img");
    img.className = `screenshot-slide${index === activeScreenshotIndex ? " active" : ""}`;
    img.src = entry.previewUrl;
    img.alt = `截图 ${index + 1}`;
    img.dataset.index = String(index);
    inner.appendChild(img);
  }

  const onAddPage = isAddScreenshotPage(activeScreenshotIndex);
  addSlide.classList.toggle("hidden", !onAddPage);
  counter.textContent = `${Math.min(activeScreenshotIndex + 1, totalScreenshotPages())} / ${totalScreenshotPages()}`;

  $("btn-screenshot-prev").disabled = activeScreenshotIndex === 0;
  $("btn-screenshot-next").disabled = activeScreenshotIndex >= totalScreenshotPages() - 1;
  $("btn-screenshot-remove").classList.toggle("hidden", onAddPage);
  $("btn-screenshot-replace").classList.toggle("hidden", onAddPage);
}

function setScreenshotEntries(entries, preferredIndex = 0) {
  screenshotEntries = entries.slice(0, SCREENSHOT_MAX_COUNT);
  activeScreenshotIndex = Math.min(
    Math.max(preferredIndex, 0),
    Math.max(totalScreenshotPages() - 1, 0),
  );
  renderScreenshotGallery();
}

async function previewUrlForLocalPath(localPath) {
  const res = await window.storeClientDemo.getLocalImagePreview(localPath);
  if (res.ok && res.dataUrl) {
    return res.dataUrl;
  }
  return "";
}

async function entriesFromPaths(paths) {
  const entries = [];
  for (const path of paths.filter(Boolean)) {
    const previewUrl = isStoreAssetRef(path)
      ? publicAssetUrl(objectKeyFromStoreRef(path))
      : await previewUrlForLocalPath(path);
    entries.push({
      id: uniqueId(),
      path,
      previewUrl: previewUrl || publicAssetUrl(path),
    });
  }
  return entries;
}

function platformLabel(platform) {
  return PLATFORM_LABELS[platform] ?? platform;
}

function switchScreenshotPlatform(platform) {
  if (!platform || platform === screenshotPlatform) {
    return;
  }
  if (screenshotPlatform) {
    screenshotsByPlatform[screenshotPlatform] = {
      entries: screenshotEntries,
      activeIndex: activeScreenshotIndex,
    };
  }
  screenshotPlatform = platform;
  const saved = screenshotsByPlatform[platform];
  screenshotEntries = saved?.entries ?? [];
  activeScreenshotIndex = saved?.activeIndex ?? 0;
  $("screenshot-platform-label").textContent = platformLabel(platform);
  renderScreenshotGallery();
}

function platformScreenshotCount(platform) {
  return platform === screenshotPlatform
    ? screenshotEntries.length
    : (screenshotsByPlatform[platform]?.entries.length ?? 0);
}

/** 只写入指定平台的截图；该平台不是当前平台时不影响界面 */
async function setPlatformScreenshotPaths(platform, paths) {
  const entries = (await entriesFromPaths(paths)).slice(0, SCREENSHOT_MAX_COUNT);
  if (platform === screenshotPlatform) {
    setScreenshotEntries(entries, 0);
  } else {
    screenshotsByPlatform[platform] = { entries, activeIndex: 0 };
  }
}

async function seedDefaultScreenshots(paths) {
  for (const platform of Object.keys(PLATFORM_LABELS)) {
    if (platformScreenshotCount(platform) === 0) {
      await setPlatformScreenshotPaths(platform, paths);
    }
  }
}

async function appendScreenshotPaths(paths) {
  const platform = screenshotPlatform;
  const merged = [...getScreenshotPaths(), ...paths.filter(Boolean)];
  const unique = [...new Set(merged)];
  if (unique.length > SCREENSHOT_MAX_COUNT) {
    appendPublishLog(`${platformLabel(platform)} 最多可上传 ${SCREENSHOT_MAX_COUNT} 张截图，多余的已忽略`);
  }
  const startIndex = screenshotEntries.length;
  const entries = await entriesFromPaths(unique);
  if (platform !== screenshotPlatform) {
    screenshotsByPlatform[platform] = { entries: entries.slice(0, SCREENSHOT_MAX_COUNT), activeIndex: 0 };
    return;
  }
  setScreenshotEntries(entries, startIndex);
}

function removeScreenshotAt(index) {
  if (index < 0 || index >= screenshotEntries.length) {
    return;
  }
  screenshotEntries.splice(index, 1);
  activeScreenshotIndex = Math.min(activeScreenshotIndex, Math.max(totalScreenshotPages() - 1, 0));
  renderScreenshotGallery();
}

function clearAllScreenshots() {
  screenshotEntries = [];
  activeScreenshotIndex = 0;
  renderScreenshotGallery();
}

async function replaceScreenshotAt(index, localPath) {
  if (!localPath) {
    return;
  }
  const previewUrl = await previewUrlForLocalPath(localPath);
  if (index < 0 || index >= screenshotEntries.length) {
    await appendScreenshotPaths([localPath]);
    return;
  }
  screenshotEntries[index] = {
    id: screenshotEntries[index]?.id ?? uniqueId(),
    path: localPath,
    previewUrl: previewUrl || "",
  };
  renderScreenshotGallery();
}

async function refreshIconPreview() {
  const img = $("icon-preview-img");
  const placeholder = $("icon-preview-placeholder");
  const iconPath = $("field-icon").value.trim();
  let preview = "";
  if (iconPath) {
    preview = isStoreAssetRef(iconPath)
      ? publicAssetUrl(objectKeyFromStoreRef(iconPath))
      : await previewUrlForLocalPath(iconPath);
  }
  if (preview) {
    img.src = preview;
    img.classList.remove("hidden");
    placeholder.classList.add("hidden");
  } else {
    img.removeAttribute("src");
    img.classList.add("hidden");
    placeholder.classList.remove("hidden");
  }
  $("icon-store-hint").classList.toggle("hidden", !storeIconLocked);
}

function applyIdentityDraft(identity) {
  if (!identity) {
    return;
  }
  if (identity.appName) {
    $("field-app-name").value = identity.appName;
  }
  if (identity.chineseAlias) {
    $("field-chinese-alias").value = identity.chineseAlias;
  }
  if (identity.categoryId != null) {
    $("field-category").value = String(identity.categoryId);
  }
  if (identity.englishDescription) {
    $("field-en-desc").value = identity.englishDescription;
  }
  if (identity.chineseDescription) {
    $("field-zh-desc").value = identity.chineseDescription;
  }
  if (identity.websiteUrl) {
    $("field-website-url").value = identity.websiteUrl;
  }
  if (identity.privacyUrl) {
    $("field-privacy-url").value = identity.privacyUrl;
  }
  if (identity.supportContact) {
    $("field-support-url").value = identity.supportContact;
  }
}

function applyPlatformDraft(draft) {
  if (!draft) {
    return;
  }
  if (draft.supportedLanguages) {
    $("field-languages").value = draft.supportedLanguages;
  }
  if (draft.deployUrl) {
    $("field-deploy-url").value = draft.deployUrl;
  }
  if (draft.minSupportedOsVersion) {
    const select = $("field-min-os");
    if ([...select.options].some((o) => o.value === draft.minSupportedOsVersion)) {
      select.value = draft.minSupportedOsVersion;
    }
  }
}

/** 商店里该平台已有截图（取自该平台最新版本，与 Web 一致）时，只写入该平台；每个 appId+平台只加载一次 */
async function applyStorePlatformScreenshots(appId, platform, draft) {
  const key = `${appId}:${platform}`;
  if (storeScreenshotsLoaded.has(key)) {
    return;
  }
  storeScreenshotsLoaded.add(key);
  const shots = (draft?.screenshots ?? []).map((item) => item.path).filter(Boolean);
  if (shots.length > 0) {
    await setPlatformScreenshotPaths(platform, shots);
    appendPublishLog(`已加载 ${platformLabel(platform)} 平台现有截图 ${shots.length} 张`);
  }
}

async function loadPlatformPublishDraft(versionEditsAtStart = versionEditSeq) {
  const appId = getStoredAppId();
  if (!appId) {
    return;
  }
  const seq = ++platformDraftSeq;
  const platform = $("field-platform").value;
  const res = await window.storeClientDemo.loadPublishDraft({ appId, platform });
  if (!res.ok) {
    appendPublishLog(`加载 ${platformLabel(platform)} 平台资料失败: ${res.message ?? "未知错误"}`);
    return;
  }
  if (
    seq === platformDraftSeq &&
    platform === $("field-platform").value &&
    String(getStoredAppId() ?? "") === String(appId) &&
    res.suggestedVersion
  ) {
    applySuggestedVersion(
      appId,
      platform,
      res.suggestedVersion,
      versionEditSeq !== versionEditsAtStart,
    );
  }
  await applyStorePlatformScreenshots(appId, platform, res.platformDraft);
  if (seq !== platformDraftSeq || platform !== $("field-platform").value) {
    return;
  }
  applyIdentityDraft(res.identity);
  storeIconLocked = Boolean(res.iconAssetKey);
  // 已选本地新图标时不要被商店草稿覆盖，否则预览与即将提交的文件不一致
  const currentIcon = $("field-icon").value.trim();
  const hasLocalIcon = Boolean(currentIcon) && !isStoreAssetRef(currentIcon);
  if (res.iconPath && !hasLocalIcon) {
    $("field-icon").value = res.iconPath;
  }
  await refreshIconPreview();
  applyPlatformDraft(res.platformDraft);
}

function categoryOptionLabel(item) {
  const zh = item.name?.trim() ?? "";
  const en = item.englishName?.trim() ?? "";
  if (zh && en && zh !== en) {
    return `${zh}（${en}）`;
  }
  return zh || en || `分类 #${item.id}`;
}

function getStoredAppId() {
  const value = $("field-app-id").value.trim();
  return value || undefined;
}

function setAppNameFieldEditable(editable) {
  $("field-app-name").disabled = !editable;
}

function readEnsureAppInput() {
  const appName = $("field-app-name").value.trim();
  const bundleIdSuffix = $("field-bundle-suffix").value.trim();
  if (!appName) {
    throw new Error("请填写应用名称");
  }
  if (!bundleIdSuffix) {
    throw new Error("请填写 Bundle 后缀");
  }
  return {
    appName,
    bundleIdSuffix,
    chineseAlias: $("field-chinese-alias").value.trim() || undefined,
  };
}

function requireStoredAppId() {
  const appId = getStoredAppId();
  if (!appId) {
    throw new Error("请先点击「定位 / 创建应用」获取 appId");
  }
  return appId;
}

function readPublishInput() {
  const categoryId = Number($("field-category").value);
  if (!categoryId) {
    throw new Error("请选择应用分类");
  }
  const platform = $("field-platform").value;
  switchScreenshotPlatform(platform);
  const screenshotPaths = getScreenshotPaths();
  if (screenshotPaths.length === 0) {
    throw new Error(`请为 ${platformLabel(platform)} 平台至少添加一张截图`);
  }
  if (screenshotPaths.length > SCREENSHOT_MAX_COUNT) {
    throw new Error(`${platformLabel(platform)} 平台最多 ${SCREENSHOT_MAX_COUNT} 张截图（含复用的商店截图）`);
  }
  const iconPath = $("field-icon").value.trim();
  if (!iconPath && !storeIconLocked) {
    throw new Error("请上传应用图标");
  }
  return {
    appId: getStoredAppId(),
    appName: $("field-app-name").value.trim(),
    bundleIdSuffix: $("field-bundle-suffix").value.trim(),
    version: $("field-version").value.trim(),
    deployUrl: $("field-deploy-url").value.trim() || undefined,
    releaseNotes: $("field-release-notes").value.trim() || undefined,
    supportedLanguages: $("field-languages").value.trim() || "English, 中文",
    englishDescription: $("field-en-desc").value.trim(),
    chineseAlias: $("field-chinese-alias").value.trim() || undefined,
    chineseDescription: $("field-zh-desc").value.trim() || undefined,
    websiteUrl: $("field-website-url").value.trim() || undefined,
    privacyUrl: $("field-privacy-url").value.trim() || undefined,
    supportContact: $("field-support-url").value.trim() || undefined,
    categoryId,
    iconPath,
    screenshotPaths,
    platform,
    artifactMode: readArtifactMode(),
    installerPath: $("field-installer").value.trim() || undefined,
    installerPathX64: $("field-installer-x64").value.trim() || undefined,
    minSupportedOsVersion: $("field-min-os").value || undefined,
  };
}

function agentOsApiPlatform(code) {
  if (code === "MAC") return "MAC";
  if (code === "WINDOWS") return "WINDOWS";
  if (code === "LINUX") return "LINUX";
  return "MAC";
}

function showPublishError(res) {
  if (res.code === "AGENTOS_REAUTH_REQUIRED") {
    appendPublishLog("WEB 需要 AgentOS 存库凭据：请到「会话」页点击「链接 AgentOS (WEB)」。");
  }
  if (res.code === "WEB_OAUTH_SECRET_ALREADY_EXISTS") {
    appendPublishLog(
      "该应用已有 OAuth 密钥，无法再次明文展示。若需新密钥，请点击「重置 Client Secret」（旧密钥将立即失效，新密钥仅显示一次）。",
    );
  }
  if (res.issues) {
    publishResult.textContent = JSON.stringify(res.issues, null, 2);
  } else {
    publishResult.textContent = JSON.stringify(res, null, 2);
  }
}

function parseWebCallbackUrlLines(text) {
  return String(text ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function readWebOAuthInput() {
  const appId = requireStoredAppId();
  const callbackUrl = parseWebCallbackUrlLines($("field-web-callback-urls").value);
  if (callbackUrl.length === 0) {
    throw new Error("请至少填写一行登录回调地址");
  }
  const logoutNotifyUrl = $("field-web-logout-notify").value.trim() || undefined;
  return { appId, callbackUrl, logoutNotifyUrl };
}

function fillServerFields(config) {
  $("field-agentos-base").value = config.baseUrl ?? "";
  $("field-agentos-client-id").value = config.clientId ?? "";
  $("field-agentos-redirect-uri").value = config.redirectUri ?? "";
}

function readServerFields() {
  return {
    baseUrl: $("field-agentos-base").value.trim(),
    clientId: $("field-agentos-client-id").value.trim(),
    redirectUri: $("field-agentos-redirect-uri").value.trim(),
  };
}

function setServerStatus(text) {
  serverStatusEl.textContent = text ?? "";
}

async function loadServerConfigUi() {
  const res = await window.storeClientDemo.getServerConfig();
  serverDefaults = res.defaults;
  fillServerFields(res.current);
}

async function applyServerConfigFromUi() {
  setServerStatus("正在应用…");
  loopbackLoginSeq++;
  const payload = readServerFields();
  const res = await window.storeClientDemo.applyServerConfig(payload);
  if (!res.ok) {
    setServerStatus(res.message ?? "应用失败");
    return;
  }
  fillServerFields(res.config);
  setServerStatus("已应用并保存；若 API 不可达，请先检查地址再登录。");
  categoriesLoaded = false;
  await refreshState();
  void loadCategories(true);
}

async function refreshState() {
  const state = await window.storeClientDemo.getState();
  if (state.ok) {
    tokenBox.value = formatSession(state.session);
  }
}

function setupTabs() {
  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => {
      const name = tab.dataset.tab;
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".tab-panel").forEach((panel) => {
        panel.classList.toggle("active", panel.id === `panel-${name}`);
      });
      if (name === "publish") {
        void loadCategories();
      }
    });
  }
}

async function loadCategories(force = false) {
  if (categoriesLoaded && !force) {
    return;
  }
  const select = $("field-category");
  const previous = select.value;
  select.innerHTML = "";
  const loading = document.createElement("option");
  loading.value = "";
  loading.textContent = "加载分类…";
  select.appendChild(loading);

  const res = await window.storeClientDemo.listCategories();
  select.innerHTML = "";
  if (!res.ok || !(res.categories ?? []).length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = res.ok ? "（无可用分类）" : `加载失败: ${res.message}`;
    select.appendChild(opt);
    categoriesLoaded = false;
    return;
  }

  for (const item of res.categories) {
    const opt = document.createElement("option");
    opt.value = String(item.id);
    opt.textContent = categoryOptionLabel(item);
    select.appendChild(opt);
  }
  categoriesLoaded = true;
  if (previous && [...select.options].some((o) => o.value === previous)) {
    select.value = previous;
  }
}

async function loadMinOsVersions(platformCode) {
  const apiPlatform = agentOsApiPlatform(platformCode);
  if (apiPlatform === minOsPlatformKey && $("field-min-os").options.length > 0) {
    return;
  }
  minOsPlatformKey = apiPlatform;
  const select = $("field-min-os");
  select.innerHTML = "";
  const loading = document.createElement("option");
  loading.value = "";
  loading.textContent = "加载中…";
  select.appendChild(loading);

  const res = await window.storeClientDemo.listAgentOsVersions(apiPlatform);
  select.innerHTML = "";
  if (!res.ok || !(res.versions ?? []).length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = res.ok ? "（无可用版本，请先登录）" : `加载失败: ${res.message}`;
    select.appendChild(opt);
    return;
  }
  for (const item of res.versions) {
    const opt = document.createElement("option");
    opt.value = item.version;
    opt.textContent = item.version;
    select.appendChild(opt);
  }
}

function applyDefaultPathsForPlatform(platform, mode) {
  const s = cachedDefaults?.samples ?? {};
  if (platform === "WEB") return;
  if (mode === "upload") {
    if (platform === "MAC" && s.macosZip) $("field-installer").value = s.macosZip;
    if (platform === "WINDOWS" && s.windowsZip) $("field-installer").value = s.windowsZip;
    if (platform === "LINUX") {
      $("field-installer").value = "";
      $("field-installer-x64").value = "";
    }
  }
}

function syncPlatformFields() {
  const platform = $("field-platform").value;
  const isWeb = platform === "WEB";
  const isLinux = platform === "LINUX";

  switchScreenshotPlatform(platform);
  $("row-deploy-url").classList.toggle("hidden", !isWeb);
  $("row-web-oauth").classList.toggle("hidden", !isWeb);
  $("row-installer-upload").classList.toggle("hidden", isWeb);
  $("row-installer-upload-x64").classList.toggle("hidden", !isLinux);
  $("row-min-os").classList.toggle("hidden", isWeb);
  if (platform === "MAC") {
    $("label-installer-upload").textContent = "macOS 安装包 (.zip)";
    $("field-installer").placeholder = "选择 zip";
  } else if (platform === "WINDOWS") {
    $("label-installer-upload").textContent = "Windows 安装包 (.zip)";
    $("field-installer").placeholder = "选择 zip";
  } else if (platform === "LINUX") {
    $("label-installer-upload").textContent = "AgentOS arm64 安装包 (.agt，可选）";
    $("label-installer-upload-x64").textContent = "AgentOS x64 安装包 (.agt，可选）";
    $("field-installer").placeholder = "可选：选择 arm64 .agt";
    $("field-installer-x64").placeholder = "可选：选择 x64 .agt（与 arm64 至少填一个）";
  }

  if (!isWeb) {
    void loadMinOsVersions(platform);
    applyDefaultPathsForPlatform(platform, readArtifactMode());
  }
  // 防御性修复：确保 bundle 后缀始终可编辑（Web OAuth 注册/重置后不应被锁住）
  $("field-bundle-suffix").disabled = false;
}

async function pickIntoField(fieldId, opts) {
  const res = await window.storeClientDemo.pickFile(opts);
  if (res.ok && res.path) {
    $(fieldId).value = res.path;
  }
}

$("btn-apply-server").addEventListener("click", () => {
  void applyServerConfigFromUi();
});

$("btn-reset-server").addEventListener("click", () => {
  if (serverDefaults) {
    fillServerFields(serverDefaults);
    setServerStatus("已填入内置默认，请点击「应用配置」生效。");
  }
});

async function initDefaults() {
  await loadServerConfigUi();
  cachedDefaults = await window.storeClientDemo.getDefaults();
  if (cachedDefaults.iconPath) $("field-icon").value = cachedDefaults.iconPath;
  const defaultShots = cachedDefaults.screenshotPaths?.length
    ? cachedDefaults.screenshotPaths
    : cachedDefaults.screenshotPath
      ? [cachedDefaults.screenshotPath]
      : [];
  switchScreenshotPlatform($("field-platform").value);
  if (defaultShots.length) {
    // 每个平台各自一份初始截图，之后各平台独立编辑
    void seedDefaultScreenshots(defaultShots);
  }
  void refreshIconPreview();
  $("field-app-name").value = "SDK Demo App";
  $("field-bundle-suffix").value = randomSuffix();
  $("field-version").value = defaultVersion();
  $("field-deploy-url").value = "https://example.com/sdk-demo";
  $("field-web-callback-urls").value = "https://example.com/oauth/callback";
  $("field-web-logout-notify").value = "https://example.com/oauth/logout-notify";
  void loadCategories();
  syncPlatformFields();
}

for (const radio of document.querySelectorAll('input[name="artifact-mode"]')) {
  radio.addEventListener("change", syncPlatformFields);
}

$("btn-login").addEventListener("click", async () => {
  const seq = ++loopbackLoginSeq;
  setStatus("正在打开浏览器…（关闭浏览器未授权时可再次点击）");
  const res = await window.storeClientDemo.login();
  if (seq !== loopbackLoginSeq) {
    return;
  }
  if (res.ok) {
    setStatus("登录成功");
    tokenBox.value = formatSession(res.session);
    void loadCategories(true);
    syncPlatformFields();
  } else if (res.message?.includes("授权已取消")) {
    setStatus("已取消上一次授权，请在新打开的浏览器中完成操作");
  } else {
    setStatus(res.message);
  }
});

$("btn-refresh-token").addEventListener("click", async () => {
  setStatus("刷新 Token…");
  const res = await window.storeClientDemo.refreshToken();
  if (res.ok) {
    setStatus("Token 已刷新");
    tokenBox.value = formatSession(res.session);
  } else {
    setStatus(res.message);
  }
});

function fillProfileFields(me) {
  if (!me) return;
  if (me.displayName) $("field-display-name").value = me.displayName;
  if (me.bundleIdPrefix) $("field-bundle-prefix").value = me.bundleIdPrefix;
}

$("btn-whoami").addEventListener("click", async () => {
  setStatus("请求开发者资料…");
  const res = await window.storeClientDemo.whoami();
  if (res.ok) {
    setStatus("whoami 成功");
    whoamiBox.textContent = JSON.stringify(res.me, null, 2);
    fillProfileFields(res.me);
  } else {
    setStatus(res.message);
  }
});

$("btn-profile").addEventListener("click", async () => {
  setStatus("正在保存开发者资料…");
  const res = await window.storeClientDemo.openProfile({
    displayName: $("field-display-name").value.trim(),
    bundleIdPrefix: $("field-bundle-prefix").value.trim(),
  });
  if (res.ok) {
    setStatus("开发者资料已保存");
    whoamiBox.textContent = JSON.stringify(res.me, null, 2);
    fillProfileFields(res.me);
  } else {
    setStatus(res.message);
    if (res.me) {
      whoamiBox.textContent = JSON.stringify(res.me, null, 2);
      fillProfileFields(res.me);
    }
  }
});

$("btn-logout").addEventListener("click", async () => {
  const res = await window.storeClientDemo.logout();
  if (res.ok) {
    setStatus("已注销");
    tokenBox.value = "（未登录）";
    whoamiBox.textContent = "";
  } else {
    setStatus(res.message);
  }
});

let listAppsRequestSeq = 0;

$("btn-list-apps").addEventListener("click", async () => {
  const requestSeq = ++listAppsRequestSeq;
  setStatus(requestSeq > 1 ? "再次点击：取消上一次并重新刷新列表…" : "刷新应用列表…");
  appsBox.textContent = "加载中…";
  try {
    const res = await window.storeClientDemo.listApps();
    if (requestSeq !== listAppsRequestSeq) {
      return;
    }
    if (res.cancelled) {
      return;
    }
    if (res.ok) {
      appsBox.textContent = JSON.stringify(res.apps, null, 2);
      setStatus(`已加载 ${res.apps.length} 个应用`);
    } else {
      appsBox.textContent = res.message;
      setStatus(res.message);
    }
  } catch (err) {
    if (requestSeq !== listAppsRequestSeq) {
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    appsBox.textContent = message;
    setStatus(message);
  }
});

$("field-platform").addEventListener("change", () => {
  minOsPlatformKey = "";
  syncPlatformFields();
  void loadPlatformPublishDraft();
});

async function pickScreenshotFiles(multi) {
  const res = await window.storeClientDemo.pickFile({
    title: multi ? "选择截图（可多选）" : "选择截图",
    multi,
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg"] }],
  });
  if (res.ok && res.paths?.length) {
    return res.paths;
  }
  if (res.ok && res.path) {
    return [res.path];
  }
  return [];
}

$("btn-pick-icon").addEventListener("click", async () => {
  const res = await window.storeClientDemo.pickFile({
    title: "选择应用图标",
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg"] }],
  });
  if (res.ok && res.path) {
    $("field-icon").value = res.path;
    await refreshIconPreview();
  }
});

async function handleAppendScreenshots() {
  if (screenshotEntries.length >= SCREENSHOT_MAX_COUNT) {
    appendPublishLog(`${platformLabel(screenshotPlatform)} 最多可上传 ${SCREENSHOT_MAX_COUNT} 张截图`);
    return;
  }
  const paths = await pickScreenshotFiles(true);
  if (paths.length) {
    await appendScreenshotPaths(paths);
  }
}

$("btn-add-screenshots").addEventListener("click", () => {
  void handleAppendScreenshots();
});
$("btn-add-screenshots-empty").addEventListener("click", () => {
  void handleAppendScreenshots();
});

$("btn-clear-screenshots").addEventListener("click", () => {
  if (window.confirm(`确认清空 ${platformLabel(screenshotPlatform)} 平台的所有截图？`)) {
    clearAllScreenshots();
  }
});

$("btn-screenshot-prev").addEventListener("click", () => {
  if (activeScreenshotIndex > 0) {
    activeScreenshotIndex -= 1;
    renderScreenshotGallery();
  }
});

$("btn-screenshot-next").addEventListener("click", () => {
  if (activeScreenshotIndex < totalScreenshotPages() - 1) {
    activeScreenshotIndex += 1;
    renderScreenshotGallery();
  }
});

$("btn-screenshot-remove").addEventListener("click", () => {
  if (isAddScreenshotPage(activeScreenshotIndex)) {
    return;
  }
  removeScreenshotAt(activeScreenshotIndex);
});

$("btn-screenshot-replace").addEventListener("click", () => {
  void (async () => {
    const paths = await pickScreenshotFiles(false);
    if (paths[0]) {
      await replaceScreenshotAt(activeScreenshotIndex, paths[0]);
    }
  })();
});

$("btn-pick-installer").addEventListener("click", () => {
  const platform = $("field-platform").value;
  const extensions = platform === "LINUX" ? ["agt"] : ["zip"];
  void pickIntoField("field-installer", {
    title: "选择安装包",
    filters: [{ name: "安装包", extensions }],
  });
});

$("btn-pick-installer-x64").addEventListener("click", () => {
  void pickIntoField("field-installer-x64", {
    title: "选择 AgentOS x64 安装包",
    filters: [{ name: "安装包", extensions: ["agt"] }],
  });
});

$("field-bundle-suffix").addEventListener("input", () => {
  $("field-app-id").value = "";
  setAppNameFieldEditable(true);
  if (versionContext !== null) {
    versionContext = null;
    versionManuallyEdited = false;
    $("field-version").value = defaultVersion();
  }
});

const WEB_OAUTH_RESET_CONFIRM =
  "重置 Client Secret？\n\n旧密钥将立即失效，新密钥仅显示一次，请确认已保存后再重置。";

function setWebOAuthButtonsBusy(busy) {
  $("btn-configure-web-oauth").disabled = busy;
  $("btn-update-web-oauth-callback").disabled = busy;
  $("btn-rotate-web-oauth-secret").disabled = busy;
  // 防御性修复：注册 / 重置 Client Secret 后，确保 bundle 后缀仍可编辑
  $("field-bundle-suffix").disabled = false;
}

$("btn-configure-web-oauth").addEventListener("click", async () => {
  publishLog.textContent = "";
  publishResult.textContent = "";
  let payload;
  try {
    payload = readWebOAuthInput();
  } catch (err) {
    appendPublishLog(err instanceof Error ? err.message : String(err));
    return;
  }
  appendPublishLog("调用 storeClient.webOAuth.configure…");
  setWebOAuthButtonsBusy(true);
  try {
    const res = await window.storeClientDemo.configureWebOAuth(payload);
    if (res.ok) {
      appendPublishLog("已登记回调；请立即复制并妥善保存 clientSecret（仅显示一次）");
      publishResult.textContent = JSON.stringify(res.credentials, null, 2);
    } else {
      appendPublishLog(`失败: ${res.message}`);
      showPublishError(res);
    }
  } finally {
    setWebOAuthButtonsBusy(false);
  }
});

$("btn-update-web-oauth-callback").addEventListener("click", async () => {
  let payload;
  try {
    payload = readWebOAuthInput();
  } catch (err) {
    appendPublishLog(err instanceof Error ? err.message : String(err));
    return;
  }
  // 保留当前显示的一次性密钥，避免更新地址后无法再复制
  let previousCredentials = null;
  try {
    const previous = JSON.parse(publishResult.textContent);
    if (previous?.clientSecret && String(previous.clientId) === String(payload.appId)) {
      previousCredentials = previous;
    }
  } catch {
    // 当前结果不是凭据对象
  }
  publishLog.textContent = "";
  appendPublishLog("调用 storeClient.webOAuth.updateCallback…");
  setWebOAuthButtonsBusy(true);
  try {
    const res = await window.storeClientDemo.updateWebOAuthCallback(payload);
    if (res.ok) {
      appendPublishLog("Web 回调地址已更新，Client Secret 保持不变");
      publishResult.textContent = JSON.stringify(
        previousCredentials ? { ...previousCredentials, ...res.callback, logoutNotifyUrl: res.callback.logoutNotifyUrl } : res.callback,
        null,
        2,
      );
    } else {
      appendPublishLog(`失败: ${res.message}`);
      if (!previousCredentials) {
        showPublishError(res);
      }
    }
  } catch (err) {
    appendPublishLog(`失败: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    setWebOAuthButtonsBusy(false);
  }
});

$("btn-rotate-web-oauth-secret").addEventListener("click", async () => {
  let appId;
  try {
    appId = requireStoredAppId();
  } catch (err) {
    appendPublishLog(err instanceof Error ? err.message : String(err));
    return;
  }
  if (!window.confirm(WEB_OAUTH_RESET_CONFIRM)) {
    return;
  }
  publishLog.textContent = "";
  publishResult.textContent = "";
  appendPublishLog("调用 storeClient.webOAuth.rotateSecret…");
  setWebOAuthButtonsBusy(true);
  try {
    const res = await window.storeClientDemo.rotateWebOAuthSecret(appId);
    if (res.ok) {
      appendPublishLog("Client Secret 已重置；请立即复制并妥善保存（仅显示一次）");
      publishResult.textContent = JSON.stringify(res.credentials, null, 2);
    } else {
      appendPublishLog(`失败: ${res.message}`);
      showPublishError(res);
    }
  } finally {
    setWebOAuthButtonsBusy(false);
  }
});

let ensureAppRequestSeq = 0;

$("btn-ensure-app").addEventListener("click", async () => {
  const requestSeq = ++ensureAppRequestSeq;
  const versionEditsAtStart = versionEditSeq;
  let basics;
  try {
    basics = readEnsureAppInput();
  } catch (err) {
    appendPublishLog(err instanceof Error ? err.message : String(err));
    return;
  }
  if (requestSeq === 1) {
    publishLog.textContent = "";
    publishResult.textContent = "";
  }
  appendPublishLog(
    requestSeq > 1
      ? "再次点击：已请求取消上一次并重新开始定位/创建…"
      : "按 Bundle ID 定位或创建商店应用…",
  );
  try {
    const res = await window.storeClientDemo.ensureApp(basics);
    if (requestSeq !== ensureAppRequestSeq) {
      return;
    }
    if (res.cancelled) {
      return;
    }
    if (res.ok) {
      $("field-app-id").value = String(res.appId);
      setAppNameFieldEditable(false);
      if (res.created) {
        applySuggestedVersion(
          res.appId,
          $("field-platform").value,
          defaultVersion(),
          versionEditSeq !== versionEditsAtStart,
        );
      }
      if (res.storeAppName) {
        $("field-app-name").value = res.storeAppName;
      }
      if (res.identityDraft) {
        applyIdentityDraft(res.identityDraft);
        storeIconLocked = Boolean(res.identityDraft.iconAssetKey);
        if (res.identityDraft.iconAssetKey) {
          $("field-icon").value = storeObjectKeyRef(res.identityDraft.iconAssetKey);
        }
        await refreshIconPreview();
      }
      appendPublishLog(res.created ? `已创建 appId=${res.appId}` : `已定位 appId=${res.appId}`);
      publishResult.textContent = JSON.stringify(res, null, 2);
      if (!res.created) {
        const pending = res.pendingReviews ?? [];
        replacePendingReviewTargetsForApp(res.appId, pending);
        if (pending.length > 0) {
          appendPublishLog(
            `商店中有 ${pending.length} 个待审核版本：${pending.map(reviewTargetLabel).join("、")}`,
          );
        }
        for (const key of [...storeScreenshotsLoaded]) {
          if (key.startsWith(`${res.appId}:`)) {
            storeScreenshotsLoaded.delete(key);
          }
        }
        await loadPlatformPublishDraft(versionEditsAtStart);
      }
    } else {
      appendPublishLog(`失败: ${res.message}`);
      showPublishError(res);
    }
  } catch (err) {
    if (requestSeq !== ensureAppRequestSeq) {
      return;
    }
    appendPublishLog(err instanceof Error ? err.message : String(err));
  }
});

$("btn-preflight").addEventListener("click", async () => {
  publishLog.textContent = "";
  publishResult.textContent = "";
  appendPublishLog("运行本地预检…");
  let input;
  try {
    requireStoredAppId();
    input = readPublishInput();
  } catch (err) {
    appendPublishLog(err instanceof Error ? err.message : String(err));
    return;
  }
  const res = await window.storeClientDemo.preflight(input);
  if (res.ok) {
    appendPublishLog("预检通过");
    publishResult.textContent = JSON.stringify({ ok: true }, null, 2);
  } else {
    const summary =
      Array.isArray(res.issues) && res.issues.length > 0
        ? res.issues.map((item) => item.message).join("；")
        : res.message ?? "存在校验问题";
    appendPublishLog(`预检失败: ${summary}`);
    showPublishError(res);
  }
});

function normalizeDemoPlatform(code) {
  const p = String(code ?? "").trim().toUpperCase();
  if (p === "MACOS" || p === "DARWIN" || p === "MAC") return "MAC";
  if (p === "WIN" || p === "WINDOWS") return "WINDOWS";
  return p;
}

function platformVersionIdFromSubmission(submission, platform) {
  const rows = Array.isArray(submission) ? submission : [];
  const target = normalizeDemoPlatform(platform);
  const row =
    rows.find((item) => normalizeDemoPlatform(item?.platform) === target) ??
  rows.find((item) => !item?.platform) ??
    rows[0];
  const id = row?.platformVersionId;
  return id == null || id === "" ? null : id;
}

function bindReviewTargetAfterSubmit(input, publishResultPayload) {
  const appId = publishResultPayload?.appId ?? input.appId;
  const platformVersionId = platformVersionIdFromSubmission(
    publishResultPayload?.submission,
    input.platform,
  );
  if (platformVersionId == null) {
    appendPublishLog("未拿到 platformVersionId，无法轮询或撤销审核");
    return;
  }
  if (appId == null || appId === "") {
    appendPublishLog("未拿到 appId，无法撤销该版本审核");
    return;
  }
  upsertPendingReviewTargets([
    {
      appId,
      platform: input.platform,
      version: input.version,
      platformVersionId,
    },
  ]);
  appendPublishLog(
    `提交成功；当前共 ${pendingReviewTargets.length} 个待审核版本：${pendingReviewTargets
      .map(reviewTargetLabel)
      .join("、")}`,
  );
  if (!reviewPolling) {
    appendPublishLog("可点击「开始轮询审核结果」查看进度");
  }
}

let lastPublishResult = null;

async function runReviewPollLoop() {
  const targets = pendingReviewTargets.slice();
  if (targets.length === 0) {
    appendPublishLog("没有可轮询的审核提交，请先成功提交审核");
    return;
  }
  const seq = ++reviewPollSeq;
  setReviewPolling(true);
  appendPublishLog(`开始轮询 ${targets.length} 个待审核版本：${targets.map(reviewTargetLabel).join("、")}`);
  try {
    const poll = await window.storeClientDemo.pollReview({
      platformVersionId: targets[0].platformVersionId,
      tracks: targets.map((target) => ({
        platformVersionId: target.platformVersionId,
        appId: target.appId,
        platform: target.platform,
        version: target.version,
      })),
      intervalMs: REVIEW_POLL_INTERVAL_MS,
      fixedInterval: true,
    });
    if (seq !== reviewPollSeq) {
      return;
    }
    if (poll.canceled) {
      appendPublishLog("轮询已取消");
      return;
    }
    applyReviewPollResult(poll, lastPublishResult);
    if (poll.ok) {
      appendPublishLog("所有待审核版本均已到达终态，轮询已结束");
    }
  } catch (err) {
    if (seq === reviewPollSeq) {
      appendPublishLog(`轮询失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    if (seq === reviewPollSeq) {
      setReviewPolling(false);
    }
  }
}

$("btn-publish").addEventListener("click", async () => {
  publishLog.textContent = "";
  publishResult.textContent = "";
  appendPublishLog("开始提交…");
  let input;
  try {
    requireStoredAppId();
    input = readPublishInput();
  } catch (err) {
    appendPublishLog(err instanceof Error ? err.message : String(err));
    return;
  }
  $("btn-publish").disabled = true;
  try {
    const res = await window.storeClientDemo.submit(input);
    if (res.canceled) {
      appendPublishLog("用户取消");
      return;
    }
    if (res.ok) {
      lastPublishResult = res.result;
      publishResult.textContent = JSON.stringify(res.result, null, 2);
      void window.storeClientDemo.listApps().then((list) => {
        if (list.ok) appsBox.textContent = JSON.stringify(list.apps, null, 2);
      });
      bindReviewTargetAfterSubmit(input, res.result);
    } else {
      appendPublishLog(`失败: ${res.message}`);
      showPublishError(res);
    }
  } finally {
    $("btn-publish").disabled = false;
  }
});

$("btn-poll-review").addEventListener("click", async () => {
  if (reviewPolling) {
    await window.storeClientDemo.stopPollReview();
    return;
  }
  await runReviewPollLoop();
});

$("btn-cancel-review").addEventListener("click", async () => {
  if (pendingReviewTargets.length === 0) {
    appendPublishLog("没有可撤销的待审核提交");
    return;
  }
  const currentPlatform = normalizeDemoPlatform($("field-platform").value);
  const targets = [...pendingReviewTargets].sort(
    (a, b) =>
      Number(normalizeDemoPlatform(b.platform) === currentPlatform) -
      Number(normalizeDemoPlatform(a.platform) === currentPlatform),
  );
  $("btn-cancel-review").disabled = true;
  try {
    const res = await window.storeClientDemo.cancelReview({ targets });
    if (res.canceled) {
      appendPublishLog("已取消撤销操作");
      return;
    }
    const doneKeys = new Set((res.cancelled ?? []).map(reviewTargetKey));
    for (const item of res.failed ?? []) {
      if (String(item.message ?? "").includes("没有待审核版本")) {
        doneKeys.add(reviewTargetKey(item.target));
      }
    }
    removePendingReviewTargets((target) => doneKeys.has(reviewTargetKey(target)));
    if (res.ok) {
      appendPublishLog(`审核已撤销：${(res.cancelled ?? []).map(reviewTargetLabel).join("、")}`);
    } else {
      appendPublishLog(`撤销失败: ${res.message}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendPublishLog(`撤销失败: ${message}`);
  } finally {
    updateReviewButtons();
  }
});

window.storeClientDemo.onProgress((message) => {
  appendPublishLog(message);
});

window.storeClientDemo.onReviewSettled((result) => {
  appendPublishLog(`[${reviewTargetLabel(result)}] ${reviewOutcomeText(result.reviewStatus)}`);
  removePendingReviewTargets(
    (target) => String(target.platformVersionId) === String(result.platformVersionId),
  );
});

setupTabs();
void initDefaults();
void refreshState();
updateReviewButtons();