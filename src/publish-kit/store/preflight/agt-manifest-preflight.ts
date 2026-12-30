import { validateAdvancedManifest } from "./agt-advanced-manifest.js";
import {
  AppJsonDuplicateKeyError,
  isFiniteInteger,
  isIntegralNumber,
  isNullish,
  isObject,
  jsonNodeFromPlain,
  jsonNodeToPlain,
  objectGet,
  objectHas,
  parseAppJsonStrict,
  type JsonNode,
} from "./agt-json.js";
import { InstallerValidationErrorCode as C } from "./installer-validation-codes.js";

export type AgtManifestPreflightContext = {
  expectedBundleId?: string;
  expectedArch?: "arm64" | "x64";
  platformSlot?: string;
};

const REQUIRED_MANIFEST_VERSION = 1;
const REQUIRED_RPC_VERSION = 2;
const ALLOWED_ARCHITECTURES = new Set(["arm64", "x64", "any"]);
const ALLOWED_APP_TYPES = new Set(["process", "url"]);
const ALLOWED_OPEN_MODES = new Set(["window", "workspace", "browser"]);
const ALLOWED_URL_OPEN_MODES = new Set(["window", "workspace"]);
const ALLOWED_TITLE_BARS = new Set(["system", "overlay"]);
const ALLOWED_RUN_TYPES = new Set(["process", "static"]);
const MAX_PATH_LENGTH = 512;
const MAX_FRONTEND_ENTRY_LENGTH = 2048;
const MAX_WIDTH = 2400;
const MAX_HEIGHT = 1800;
const MIN_PROCESS_PORT = 1;
const MAX_PROCESS_PORT = 65535;
const MIN_HTTP_STATUS = 200;
const MAX_HTTP_STATUS = 599;

type OpenCheck = {
  present: boolean;
  modeLiteral: string | null;
  hasUrlKey: boolean;
  urlTextual: boolean;
  urlValue: string | null;
};

type RunCheck = {
  usable: boolean;
  typeLiteral: string | null;
  portTypeValid: boolean;
  portValue: number;
  autoStart: boolean | null;
};

const EMPTY_RUN: RunCheck = {
  usable: false,
  typeLiteral: null,
  portTypeValid: false,
  portValue: 0,
  autoStart: null,
};

/** 从已解析对象收集 S3–S8 错误码（S2 仅在原始 JSON 文本路径执行） */
export function collectAgtManifestPreflightCodes(
  root: Record<string, unknown>,
  ctx: AgtManifestPreflightContext,
): string[] {
  return validateManifestNode(jsonNodeFromPlain(root), ctx);
}

/** S2 严格解析 app.json 文本，失败仅返回本步错误码 */
export function collectAgtManifestPreflightCodesFromJson(
  text: string,
  ctx: AgtManifestPreflightContext,
): string[] {
  try {
    return validateManifestNode(parseAppJsonStrict(text), ctx);
  } catch (error) {
    if (error instanceof AppJsonDuplicateKeyError) {
      return [C.APP_JSON_DUPLICATE_KEY];
    }
    return [C.APP_JSON_MALFORMED];
  }
}

function validateManifestNode(root: JsonNode, ctx: AgtManifestPreflightContext): string[] {
  const codes: string[] = [];
  const identity = validateIdentityFields(root, codes);
  validateArchitecture(root, identity.appType, resolvePlatformSlot(ctx), codes);
  const open = validateOpen(root, codes);
  const run = validateRun(root, identity.appType, codes);
  validateFrontend(root, identity.appType, codes);
  validateRpc(root, identity.appType, codes);
  validateData(root, codes);
  validateAdvanced(root, identity.appType, run, codes);
  validateContract(identity.appType, root, open, run, codes);
  validateBundleIdAgainstStore(root, ctx.expectedBundleId, identity.bundleIdUsable, codes);
  return unique(codes);
}

function unique(codes: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const code of codes) {
    if (!seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

function push(codes: string[], code: string): void {
  codes.push(code);
}

function resolvePlatformSlot(ctx: AgtManifestPreflightContext): string | undefined {
  if (ctx.platformSlot) {
    return ctx.platformSlot;
  }
  if (ctx.expectedArch === "arm64") {
    return "LINUX_ARM64";
  }
  if (ctx.expectedArch === "x64") {
    return "LINUX_X64";
  }
  return undefined;
}

function expectedArchitecture(platformSlot: string | undefined): string | null {
  if (platformSlot === "MAC_ARM64" || platformSlot === "LINUX_ARM64") {
    return "arm64";
  }
  if (platformSlot === "WINDOWS_X64" || platformSlot === "LINUX_X64") {
    return "x64";
  }
  return null;
}

function validateIdentityFields(
  root: JsonNode,
  codes: string[],
): { appType: string | null; bundleIdUsable: boolean } {
  validateKind(root, codes);
  validateManifestVersion(root, codes);
  validateRequiredString(root, "name", C.NAME_MISSING, C.NAME_INVALID, codes);
  validateRequiredString(root, "version", C.VERSION_MISSING, C.VERSION_INVALID, codes);
  validateOptionalString(root, "name_zh", codes);
  validateOptionalString(root, "description", codes);
  validateOptionalString(root, "description_zh", codes);
  const bundleIdUsable = validateBundleIdFormat(root, codes);
  return { appType: validateAppType(root, codes), bundleIdUsable };
}

function validateKind(root: JsonNode, codes: string[]): void {
  const kind = objectGet(root, "kind");
  if (isNullish(kind)) {
    return;
  }
  if (kind?.t === "str" && kind.v === "") {
    return;
  }
  if (kind?.t === "str" && kind.v === "application") {
    return;
  }
  push(codes, C.KIND_INVALID);
}

function validateManifestVersion(root: JsonNode, codes: string[]): void {
  const node = objectGet(root, "manifestVersion");
  if (isNullish(node)) {
    push(codes, C.MANIFEST_VERSION_MISSING);
    return;
  }
  if (!isIntegralNumber(node) || node.n !== REQUIRED_MANIFEST_VERSION) {
    push(codes, C.MANIFEST_VERSION_INVALID);
  }
}

function validateRequiredString(
  root: JsonNode,
  field: string,
  missingCode: string,
  invalidCode: string,
  codes: string[],
): void {
  const node = objectGet(root, field);
  if (isNullish(node) || (node?.t === "str" && node.v === "")) {
    push(codes, missingCode);
    return;
  }
  if (node?.t !== "str") {
    push(codes, invalidCode);
  }
}

function validateOptionalString(root: JsonNode, field: string, codes: string[]): void {
  const node = objectGet(root, field);
  if (isNullish(node)) {
    return;
  }
  if (node?.t !== "str") {
    push(codes, C.MANIFEST_FIELD_TYPE);
  }
}

function validateBundleIdFormat(root: JsonNode, codes: string[]): boolean {
  const node = objectGet(root, "bundleId");
  if (isNullish(node) || (node?.t === "str" && node.v === "")) {
    push(codes, C.BUNDLE_ID_MISSING);
    return false;
  }
  if (node?.t !== "str") {
    push(codes, C.BUNDLE_ID_INVALID);
    return false;
  }
  if (!isValidBundleId(node.v)) {
    push(codes, C.BUNDLE_ID_INVALID);
    return false;
  }
  return true;
}

function isValidBundleId(value: string): boolean {
  const id = value.toLowerCase();
  if (id.length === 0 || id.length > 253) {
    return false;
  }
  const labels = id.split(".");
  if (labels.length < 2) {
    return false;
  }
  for (const label of labels) {
    if (label.length === 0 || label.length > 63 || label.startsWith("-") || label.endsWith("-")) {
      return false;
    }
    for (let index = 0; index < label.length; index++) {
      const c = label.charCodeAt(index);
      const allowed = (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45;
      if (!allowed) {
        return false;
      }
    }
  }
  return true;
}

function validateAppType(root: JsonNode, codes: string[]): string | null {
  const node = objectGet(root, "appType");
  if (isNullish(node) || (node?.t === "str" && node.v === "")) {
    push(codes, C.APP_TYPE_MISSING);
    return null;
  }
  if (node?.t !== "str") {
    push(codes, C.APP_TYPE_NOT_STRING);
    return null;
  }
  if (!ALLOWED_APP_TYPES.has(node.v)) {
    push(codes, C.APP_TYPE_INVALID);
    return null;
  }
  return node.v;
}

function validateArchitecture(
  root: JsonNode,
  appType: string | null,
  platformSlot: string | undefined,
  codes: string[],
): void {
  const node = objectGet(root, "architecture");
  if (isNullish(node) || (node?.t === "str" && node.v === "")) {
    push(codes, C.ARCH_MISSING);
    return;
  }
  if (node?.t !== "str") {
    push(codes, C.ARCH_NOT_STRING);
    return;
  }
  const value = node.v;
  if (appType == null) {
    if (!ALLOWED_ARCHITECTURES.has(value)) {
      push(codes, architectureInvalidValueCode(platformSlot));
    }
    return;
  }
  if (appType === "url") {
    if (value !== "any") {
      push(codes, C.URL_ARCH_MUST_BE_ANY);
    }
    return;
  }
  const expected = expectedArchitecture(platformSlot);
  if (value !== expected) {
    push(codes, C.ARCH_MISMATCH);
  }
}

function architectureInvalidValueCode(platformSlot: string | undefined): string {
  const expected = expectedArchitecture(platformSlot);
  if (expected === "arm64") {
    return C.ARCH_INVALID_ARM64;
  }
  if (expected === "x64") {
    return C.ARCH_INVALID_X64;
  }
  return C.ARCH_INVALID;
}

function validateOpen(root: JsonNode, codes: string[]): OpenCheck {
  const open = objectGet(root, "open");
  if (isNullish(open)) {
    push(codes, C.OPEN_MISSING);
    return { present: false, modeLiteral: null, hasUrlKey: false, urlTextual: false, urlValue: null };
  }
  if (!isObject(open)) {
    push(codes, C.MANIFEST_OBJECT_INVALID);
    return { present: false, modeLiteral: null, hasUrlKey: false, urlTextual: false, urlValue: null };
  }
  const modeLiteral = validateOpenMode(open, codes);
  validateOpenTitleBar(open, codes);
  const urlNode = objectGet(open, "url");
  const hasUrlKey = urlNode !== undefined && urlNode.t !== "null";
  const urlTextual = hasUrlKey && urlNode?.t === "str";
  const urlValue = urlTextual && urlNode?.t === "str" ? urlNode.v : null;
  if (hasUrlKey && !urlTextual) {
    push(codes, C.OPEN_URL_INVALID);
  }
  validateOpenMultiInstance(open, codes);
  validateOpenDimension(open, "defaultWidth", MAX_WIDTH, codes);
  validateOpenDimension(open, "minWidth", MAX_WIDTH, codes);
  validateOpenDimension(open, "defaultHeight", MAX_HEIGHT, codes);
  validateOpenDimension(open, "minHeight", MAX_HEIGHT, codes);
  return { present: true, modeLiteral, hasUrlKey, urlTextual, urlValue };
}

function validateOpenMode(open: JsonNode, codes: string[]): string | null {
  const mode = objectGet(open, "mode");
  if (isNullish(mode)) {
    push(codes, C.OPEN_MODE_MISSING);
    return null;
  }
  if (mode?.t !== "str" || !ALLOWED_OPEN_MODES.has(mode.v)) {
    push(codes, C.OPEN_MODE_INVALID);
    return null;
  }
  return mode.v;
}

function validateOpenTitleBar(open: JsonNode, codes: string[]): void {
  const node = objectGet(open, "titleBar");
  if (isNullish(node)) {
    return;
  }
  if (node?.t !== "str" || !ALLOWED_TITLE_BARS.has(node.v)) {
    push(codes, C.OPEN_TITLEBAR_INVALID);
  }
}

function validateOpenMultiInstance(open: JsonNode, codes: string[]): void {
  const node = objectGet(open, "multiInstance");
  if (isNullish(node)) {
    return;
  }
  if (node?.t !== "bool") {
    push(codes, C.MANIFEST_FIELD_TYPE);
  }
}

function validateOpenDimension(open: JsonNode, field: string, max: number, codes: string[]): void {
  const node = objectGet(open, field);
  if (isNullish(node)) {
    return;
  }
  const valid = isFiniteInteger(node) && node?.t === "num" && node.n >= 1 && node.n <= max;
  if (!valid) {
    push(codes, C.OPEN_DIMENSION_INVALID);
  }
}

function validateRun(root: JsonNode, appType: string | null, codes: string[]): RunCheck {
  const run = objectGet(root, "run");
  if (appType === "url") {
    if (run !== undefined) {
      push(codes, C.URL_FORBIDS_RUN);
    }
    return EMPTY_RUN;
  }
  if (isNullish(run)) {
    if (appType === "process") {
      push(codes, C.RUN_REQUIRED);
    }
    return EMPTY_RUN;
  }
  if (!isObject(run)) {
    push(codes, C.MANIFEST_OBJECT_INVALID);
    return EMPTY_RUN;
  }
  const typeLiteral = validateRunType(run, codes);
  validateRunEntry(run, typeLiteral, codes);
  const portValue = validateRunPort(run, codes);
  validateRunHealthCheck(run, codes);
  validateRunHealthCheckStatusCodes(run, codes);
  validateRunReadyTimeout(run, codes);
  const autoStart = validateRunAutoStart(run, codes);
  validateRunEnv(run, codes);
  const portTypeValid = !hasTypeIssue(run, "port");
  return { usable: true, typeLiteral, portTypeValid, portValue, autoStart };
}

function validateRunType(run: JsonNode, codes: string[]): string | null {
  const node = objectGet(run, "type");
  if (isNullish(node)) {
    push(codes, C.RUN_TYPE_MISSING);
    return null;
  }
  if (node?.t !== "str" || !ALLOWED_RUN_TYPES.has(node.v)) {
    push(codes, C.RUN_TYPE_INVALID);
    return null;
  }
  return node.v;
}

function validateRunEntry(run: JsonNode, typeLiteral: string | null, codes: string[]): void {
  const node = objectGet(run, "entry");
  const present = node !== undefined && node.t !== "null";
  if (present && node?.t !== "str") {
    push(codes, C.RUN_ENTRY_INVALID);
    return;
  }
  const value = present && node?.t === "str" ? node.v : "";
  if (value.length === 0) {
    if (typeLiteral === "process") {
      push(codes, C.RUN_ENTRY_REQUIRED);
    }
    return;
  }
  if (!isSafeRelativePath(value)) {
    push(codes, C.RUN_ENTRY_INVALID);
  }
}

function validateRunPort(run: JsonNode, codes: string[]): number {
  const node = objectGet(run, "port");
  if (isNullish(node)) {
    return 0;
  }
  if (!isFiniteInteger(node) || node?.t !== "num") {
    push(codes, C.RUN_PORT_INVALID);
    return 0;
  }
  return node.n;
}

function validateRunHealthCheck(run: JsonNode, codes: string[]): void {
  const node = objectGet(run, "healthCheck");
  if (isNullish(node)) {
    return;
  }
  if (node?.t !== "str") {
    push(codes, C.RUN_HEALTHCHECK_INVALID);
  }
}

function validateRunHealthCheckStatusCodes(run: JsonNode, codes: string[]): void {
  const node = objectGet(run, "healthCheckStatusCodes");
  if (isNullish(node)) {
    return;
  }
  if (node?.t !== "arr") {
    push(codes, C.RUN_HEALTH_CHECK_STATUS_CODES_INVALID);
    return;
  }
  const seen = new Set<number>();
  for (const item of node.v) {
    const itemValid =
      isIntegralNumber(item) &&
      item.n >= MIN_HTTP_STATUS &&
      item.n <= MAX_HTTP_STATUS &&
      !seen.has(item.n);
    if (!itemValid) {
      push(codes, C.RUN_HEALTH_CHECK_STATUS_CODES_INVALID);
      return;
    }
    seen.add(item.n);
  }
}

function validateRunReadyTimeout(run: JsonNode, codes: string[]): void {
  const node = objectGet(run, "readyTimeout");
  if (isNullish(node)) {
    return;
  }
  if (!isFiniteInteger(node)) {
    push(codes, C.RUN_READY_TIMEOUT_INVALID);
  }
}

function validateRunAutoStart(run: JsonNode, codes: string[]): boolean | null {
  const node = objectGet(run, "autoStart");
  if (isNullish(node)) {
    return false;
  }
  if (node?.t !== "bool") {
    push(codes, C.RUN_AUTOSTART_INVALID);
    return null;
  }
  return node.v;
}

function validateRunEnv(run: JsonNode, codes: string[]): void {
  const node = objectGet(run, "env");
  if (isNullish(node)) {
    return;
  }
  if (!isObject(node)) {
    push(codes, C.RUN_ENV_INVALID);
    return;
  }
  for (const value of node.v.values()) {
    if (value.t !== "str") {
      push(codes, C.RUN_ENV_INVALID);
      return;
    }
  }
}

function hasTypeIssue(run: JsonNode, field: string): boolean {
  const node = objectGet(run, field);
  return node !== undefined && node.t !== "null" && !isFiniteInteger(node);
}

function validateFrontend(root: JsonNode, appType: string | null, codes: string[]): void {
  const frontend = objectGet(root, "frontend");
  if (appType === "url" && frontend !== undefined) {
    push(codes, C.URL_FORBIDS_FRONTEND);
    return;
  }
  if (isNullish(frontend)) {
    return;
  }
  if (!isObject(frontend)) {
    push(codes, C.MANIFEST_OBJECT_INVALID);
    return;
  }
  const entry = objectGet(frontend, "entry");
  if (isNullish(entry) || entry?.t !== "str" || !isValidFrontendEntry(entry.v)) {
    push(codes, C.FRONTEND_ENTRY_INVALID);
  }
}

function validateRpc(root: JsonNode, appType: string | null, codes: string[]): void {
  const rpc = objectGet(root, "rpc");
  if (appType === "url" && rpc !== undefined) {
    push(codes, C.URL_FORBIDS_RPC);
    return;
  }
  if (isNullish(rpc)) {
    return;
  }
  if (!isObject(rpc)) {
    push(codes, C.MANIFEST_OBJECT_INVALID);
    return;
  }
  let processOnlyViolation = false;
  const version = objectGet(rpc, "version");
  if (!isIntegralNumber(version) || version.n !== REQUIRED_RPC_VERSION) {
    push(codes, C.RPC_INVALID);
  }
  const protocol = objectGet(rpc, "protocol");
  if (protocol?.t !== "str" || protocol.v !== "opentool") {
    push(codes, C.RPC_INVALID);
  }
  const discovery = objectGet(rpc, "discovery");
  if (discovery !== undefined && discovery.t !== "null") {
    if (discovery.t !== "str" || (discovery.v !== "static" && discovery.v !== "runtime")) {
      push(codes, C.RPC_INVALID);
    } else if (discovery.v === "runtime") {
      processOnlyViolation = true;
    }
  }
  const basePath = objectGet(rpc, "basePath");
  if (
    basePath !== undefined &&
    basePath.t !== "null" &&
    (basePath.t !== "str" || basePath.v.length > MAX_PATH_LENGTH || !isSafeRpcBasePath(basePath.v))
  ) {
    push(codes, C.RPC_INVALID);
  }
  const systemMethods = objectGet(rpc, "systemMethods");
  if (systemMethods?.t === "arr" && systemMethods.v.length > 0) {
    processOnlyViolation = true;
  }
  if (processOnlyViolation && appType === "url") {
    push(codes, C.RPC_PROCESS_ONLY);
  }
}

function validateData(root: JsonNode, codes: string[]): void {
  const data = objectGet(root, "data");
  if (isNullish(data)) {
    return;
  }
  if (!isObject(data)) {
    push(codes, C.DATA_INVALID);
    return;
  }
  if (dataFlagInvalid(objectGet(data, "persistent")) || dataFlagInvalid(objectGet(data, "deleteOnUninstall"))) {
    push(codes, C.DATA_INVALID);
  }
}

function dataFlagInvalid(node: JsonNode | undefined): boolean {
  return node !== undefined && node.t !== "null" && node.t !== "bool";
}

function validateAdvanced(
  root: JsonNode,
  appType: string | null,
  run: RunCheck,
  codes: string[],
): void {
  const plain = jsonNodeToPlain(root);
  if (plain === null || typeof plain !== "object" || Array.isArray(plain)) {
    return;
  }
  validateAdvancedManifest(plain as Record<string, unknown>, appType ?? "", run.usable, run.typeLiteral, codes);
}

function validateContract(
  appType: string | null,
  root: JsonNode,
  open: OpenCheck,
  run: RunCheck,
  codes: string[],
): void {
  if (appType === "url") {
    validateUrlContract(root, open, codes);
    return;
  }
  if (appType !== "process") {
    return;
  }
  validateProcessContract(root, run, codes);
}

function validateProcessContract(root: JsonNode, run: RunCheck, codes: string[]): void {
  if (run.usable) {
    if (run.typeLiteral != null && run.typeLiteral !== "process") {
      push(codes, C.PROCESS_CONTRACT_INVALID);
    }
    if (run.portTypeValid && (run.portValue < MIN_PROCESS_PORT || run.portValue > MAX_PROCESS_PORT)) {
      push(codes, C.PROCESS_CONTRACT_INVALID);
    }
    if (run.autoStart === true) {
      push(codes, C.PROCESS_CONTRACT_INVALID);
    }
  }
  if (!objectHas(root, "frontend")) {
    push(codes, C.PROCESS_FRONTEND_REQUIRED);
  }
}

function validateUrlContract(root: JsonNode, open: OpenCheck, codes: string[]): void {
  if (hasNonNull(root, "run") || hasNonNull(root, "frontend") || hasNonNull(root, "rpc")) {
    return;
  }
  if (open.present) {
    if (open.modeLiteral != null && !ALLOWED_URL_OPEN_MODES.has(open.modeLiteral)) {
      push(codes, C.URL_CONTRACT_INVALID);
    }
    if (!open.hasUrlKey) {
      push(codes, C.OPEN_URL_MISSING);
    } else if (open.urlTextual && open.urlValue != null && !isHttpUrl(open.urlValue)) {
      push(codes, C.OPEN_URL_INVALID);
    }
  }
}

function hasNonNull(root: JsonNode, key: string): boolean {
  const node = objectGet(root, key);
  return node !== undefined && node.t !== "null";
}

function validateBundleIdAgainstStore(
  root: JsonNode,
  expectedBundleId: string | undefined,
  bundleIdUsable: boolean,
  codes: string[],
): void {
  if (!hasText(expectedBundleId)) {
    push(codes, C.REQUIRED);
    return;
  }
  if (!bundleIdUsable || expectedBundleId == null) {
    return;
  }
  const node = objectGet(root, "bundleId");
  const manifestBundleId = node?.t === "str" ? node.v.toLowerCase() : "";
  if (manifestBundleId !== expectedBundleId.toLowerCase()) {
    push(codes, C.BUNDLE_ID_MISMATCH);
  }
}

function hasText(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > MAX_PATH_LENGTH || value.startsWith("/")) {
    return false;
  }
  if (value.includes("\\") || value.includes(":")) {
    return false;
  }
  return segmentsSafe(value);
}

function isValidFrontendEntry(value: string): boolean {
  if (value.length === 0 || value.length > MAX_FRONTEND_ENTRY_LENGTH) {
    return false;
  }
  if (
    value.startsWith("//") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("..")
  ) {
    return false;
  }
  for (let index = 0; index < value.length; index++) {
    const character = value.charCodeAt(index);
    if (character <= 0x1f || character === 0x7f) {
      return false;
    }
  }
  return true;
}

function isSafeRpcBasePath(value: string): boolean {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("..") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    return false;
  }
  if (!/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(value)) {
    return false;
  }
  for (const segment of value.split("/")) {
    if (segment === ".") {
      return false;
    }
  }
  return true;
}

function segmentsSafe(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const c = value.charCodeAt(index);
    if (c <= 0x1f || c === 0x7f) {
      return false;
    }
  }
  for (const segment of value.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return false;
    }
  }
  return true;
}

function isHttpUrl(value: string): boolean {
  try {
    const uri = new URL(value);
    const scheme = uri.protocol.replace(/:$/, "").toLowerCase();
    if (scheme !== "http" && scheme !== "https") {
      return false;
    }
    return uri.hostname.length > 0;
  } catch {
    return false;
  }
}
