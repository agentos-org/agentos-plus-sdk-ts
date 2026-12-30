/**
 * S5 高级字段：对齐商店后端 AgtAdvancedManifestValidator / AgentOS AppManifest。
 * 仅累加错误码，不截断其它预审项。
 */
import { InstallerValidationErrorCode as C } from "./installer-validation-codes.js";

const NATIVE_KEYS = new Set([
  "version",
  "identity",
  "scope",
  "lastWindowClose",
  "stopGracePeriodMs",
]);
const AGENT_OWNED_ENV = new Set([
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_ID",
  "DBUS_SESSION_BUS_ADDRESS",
  "WAYLAND_DISPLAY",
  "WAYLAND_SOCKET",
  "DISPLAY",
  "XAUTHORITY",
  "AGENTOS_SESSION_ID",
  "AGENTOS_TRAY_SOCKET",
  "AGENTOS_PROVIDER_SOCKET",
  "AGENTOS_APP_RUNTIME_INSTANCE_ID",
  "AGENTOS_TUN_CONFIG_PATH",
  "AGENTOS_TUN_INTERFACE",
  "LD_PRELOAD",
  "LD_AUDIT",
]);
const DEPLOYMENT_METHODS = new Set([
  "capabilities.get",
  "operation.plan",
  "authorization.status",
  "task.get",
  "task.cancel",
  "task.events",
  "resources.list",
]);
const DEPLOYMENT_OPTIONAL_METHODS = new Set(["authorization.reauthorize", "authorization.reauthorization.get"]);
const NETWORK_METHODS = new Set([
  "capabilities.get",
  "authorization.request",
  "authorization.get",
  "authorization.cancel",
  "proxy.get",
  "proxy.enable",
  "proxy.disable",
  "tun.get",
  "tun.start",
  "tun.stop",
  "lease.list",
  "lease.release",
  "events.poll",
]);
const WAYLAND_METHODS = new Set([
  "session.start",
  "session.prepare_restart",
  "session.restart",
  "session.stop",
]);
const CONTAINER_ONLY_ACTIONS = new Set([
  "linux.device.assign",
  "linux.bind-mount",
  "linux.lxc.ensure",
  "linux.lxc.lifecycle",
]);

const PROVIDER_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PROVIDER_METHOD = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const SIDECAR_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const OPERATION_ID = /^[a-z][a-z0-9_.-]{0,63}$/;
const PARAMETER_NAME = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const NETWORK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const NETWORK_PATH = /^[A-Za-z0-9._/-]+$/;
const INTERFACE_NAME = /^[A-Za-z0-9_.-]{1,15}$/;
const TUN_CONFIG_MAX_BYTES = 4 * 1024 * 1024;

const DEPLOYMENT_PROVIDER = "org.agentos.system-deployment";
const DESKTOP_SESSION_PROVIDER = "org.agentos.desktop-session";
const WAYLAND_PROVIDER = "org.agentos.external-wayland";
const NETWORK_PROVIDER = "org.agentos.network";

type HostProvider = { id: string; methods: Set<string>; executable: boolean };

type ProviderParse = { usable: boolean; providers: HostProvider[] };

type DeploymentParse = { present: boolean; valid: boolean; containerOnlyAction: boolean };

type NetworkParse = { present: boolean; valid: boolean; proxyCount: number; tunCount: number };

const DEPLOYMENT_ABSENT: DeploymentParse = { present: false, valid: true, containerOnlyAction: false };
const NETWORK_ABSENT: NetworkParse = { present: false, valid: true, proxyCount: 0, tunCount: 0 };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addIssue(issues: string[], code: string): void {
  if (!issues.includes(code)) {
    issues.push(code);
  }
}

export function validateAdvancedManifest(
  root: Record<string, unknown>,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  issues: string[],
): void {
  const nativeV1 = validateExecution(root, appType, runUsable, runType, issues);
  const permissions = parsePermissions(root, appType, issues);
  const providers = parseProviders(root, appType, runUsable, runType, issues);
  const deployment = parseDeployment(root, issues);
  const network = parseNetwork(root, issues);
  parseSidecars(root, appType, runUsable, runType, issues);

  if (permissions !== null) {
    validatePermissionDependencies(
      root,
      permissions,
      appType,
      runUsable,
      runType,
      nativeV1,
      providers,
      deployment,
      network,
      issues,
    );
  }
  if (permissions !== null && providers.usable) {
    validateProviderCoupling(permissions, providers.providers, deployment, network, nativeV1, issues);
  }
  if (permissions !== null && providers.usable && deployment.present && deployment.valid) {
    validateDeploymentCoupling(
      root,
      permissions,
      providers.providers,
      deployment,
      appType,
      runUsable,
      runType,
      nativeV1,
      issues,
    );
  }
  if (permissions !== null && providers.usable && network.present && network.valid) {
    validateNetworkCoupling(permissions, providers.providers, network, appType, runUsable, runType, nativeV1, issues);
  }
}

function validateExecution(
  root: Record<string, unknown>,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  issues: string[],
): boolean {
  const execution = root.execution;
  if (execution == null) {
    return false;
  }
  if (!isPlainObject(execution)) {
    addIssue(issues, C.MANIFEST_OBJECT_INVALID);
    return false;
  }
  const mode = execution.mode;
  const modeNative = mode === "native";
  const modeContainer = mode === "container";
  if (!modeNative && !modeContainer) {
    addIssue(issues, C.EXECUTION_INVALID);
  } else if (modeNative && !processBackend(appType, runUsable, runType)) {
    addIssue(issues, C.EXECUTION_INVALID);
  }
  const nativeNode = execution.native;
  if (nativeNode == null) {
    return false;
  }
  if (!modeNative) {
    addIssue(issues, C.EXECUTION_NATIVE_INVALID);
    return false;
  }
  if (!nativeSchemaOk(execution, nativeNode)) {
    addIssue(issues, C.EXECUTION_NATIVE_INVALID);
    return false;
  }
  const broken =
    !processBackend(appType, runUsable, runType) || !dataPersistent(root) || forbidsAgentOwnedEnv(root);
  if (broken) {
    addIssue(issues, C.EXECUTION_NATIVE_INVALID);
  }
  const open = root.open;
  if (isPlainObject(open)) {
    const multi = open.multiInstance;
    if (multi === true) {
      addIssue(issues, C.OPEN_MULTI_INSTANCE_FORBIDDEN);
    }
  }
  return !broken;
}

function nativeSchemaOk(execution: Record<string, unknown>, nativeNode: unknown): boolean {
  if (!isPlainObject(nativeNode) || hasUnknownKeys(execution, new Set(["mode", "native"]))) {
    return false;
  }
  if (hasUnknownKeys(nativeNode, NATIVE_KEYS)) {
    return false;
  }
  const version = nativeNode.version;
  const identity = nativeNode.identity;
  const scope = nativeNode.scope;
  if (
    !integralEquals(version, 1) ||
    typeof identity !== "string" ||
    identity !== "desktop-user" ||
    typeof scope !== "string" ||
    scope !== "agentos-account"
  ) {
    return false;
  }
  const close = nativeNode.lastWindowClose;
  if (close != null && close !== "stop" && close !== "background") {
    return false;
  }
  const grace = nativeNode.stopGracePeriodMs;
  if (grace == null) {
    return true;
  }
  return typeof grace === "number" && Number.isInteger(grace) && grace >= 0 && grace <= 30000;
}

function parsePermissions(root: Record<string, unknown>, appType: string, issues: string[]): Set<string> | null {
  const raw = root.permissions;
  if (raw == null) {
    return new Set();
  }
  if (!Array.isArray(raw)) {
    addIssue(issues, C.PERMISSIONS_INVALID);
    return null;
  }
  const permissions = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || item.trim() === "" || item.length > 128) {
      addIssue(issues, C.PERMISSIONS_INVALID);
      return null;
    }
    permissions.add(item.trim());
  }
  if (appType === "url") {
    return new Set();
  }
  return permissions;
}

function parseProviders(
  root: Record<string, unknown>,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  issues: string[],
): ProviderParse {
  const raw = root.providers;
  if (raw == null) {
    return { usable: true, providers: [] };
  }
  if (!Array.isArray(raw)) {
    addIssue(issues, C.PROVIDERS_INVALID);
    return { usable: false, providers: [] };
  }
  if (!processBackend(appType, runUsable, runType) || !providerProfileOk(root)) {
    addIssue(issues, C.PROVIDERS_INVALID);
    return { usable: false, providers: [] };
  }
  if (raw.length > 32) {
    addIssue(issues, C.PROVIDERS_INVALID);
    return { usable: false, providers: [] };
  }
  const providers: HostProvider[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    const provider = parseProvider(item);
    if (provider === null || ids.has(provider.id)) {
      addIssue(issues, C.PROVIDERS_INVALID);
      return { usable: false, providers: [] };
    }
    ids.add(provider.id);
    providers.push(provider);
  }
  return { usable: true, providers };
}

function parseProvider(item: unknown): HostProvider | null {
  if (!isPlainObject(item) || hasUnknownKeys(item, new Set(["id", "methods", "executable"]))) {
    return null;
  }
  const id = item.id;
  const methods = item.methods;
  const executable = item.executable;
  if (typeof id !== "string" || id.length > 128 || !PROVIDER_ID.test(id)) {
    return null;
  }
  if (!Array.isArray(methods) || methods.length === 0 || methods.length > 64) {
    return null;
  }
  const methodSet = new Set<string>();
  for (const method of methods) {
    if (
      typeof method !== "string" ||
      method.length > 128 ||
      !PROVIDER_METHOD.test(method) ||
      methodSet.has(method)
    ) {
      return null;
    }
    methodSet.add(method);
  }
  if (executable != null && executable !== null && !safeProviderExecutable(executable)) {
    return null;
  }
  return { id, methods: methodSet, executable: executable != null };
}

function providerProfileOk(root: Record<string, unknown>): boolean {
  const execution = root.execution;
  if (execution == null) {
    return true;
  }
  if (!isPlainObject(execution)) {
    return false;
  }
  const mode = execution.mode;
  if (typeof mode !== "string") {
    return false;
  }
  if (mode === "container") {
    return true;
  }
  if (mode !== "native") {
    return false;
  }
  const nativeNode = execution.native;
  return nativeNode != null && nativeSchemaOk(execution, nativeNode);
}

function parseDeployment(root: Record<string, unknown>, issues: string[]): DeploymentParse {
  const raw = root.deployment;
  if (raw == null) {
    return DEPLOYMENT_ABSENT;
  }
  if (!deploymentShapeOk(raw)) {
    addIssue(issues, C.DEPLOYMENT_INVALID);
    return { present: true, valid: false, containerOnlyAction: false };
  }
  return { present: true, valid: true, containerOnlyAction: hasContainerOnlyAction(raw) };
}

function deploymentShapeOk(raw: unknown): boolean {
  if (!isPlainObject(raw) || hasUnknownKeys(raw, new Set(["protocolVersion", "operations"]))) {
    return false;
  }
  if (!integralEquals(raw.protocolVersion, 1)) {
    return false;
  }
  const operations = raw.operations;
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > 32) {
    return false;
  }
  const ids = new Set<string>();
  for (const operation of operations) {
    if (!operationShapeOk(operation)) {
      return false;
    }
    const id = (operation as Record<string, unknown>).id;
    if (typeof id !== "string" || ids.has(id)) {
      return false;
    }
    ids.add(id);
  }
  return true;
}

function operationShapeOk(operation: unknown): boolean {
  if (
    !isPlainObject(operation) ||
    hasUnknownKeys(operation, new Set(["id", "version", "title", "summary", "parameters", "actions"]))
  ) {
    return false;
  }
  const id = operation.id;
  const version = operation.version;
  const title = operation.title;
  const summary = operation.summary;
  const actions = operation.actions;
  if (typeof id !== "string" || !OPERATION_ID.test(id)) {
    return false;
  }
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return false;
  }
  if (
    typeof title !== "string" ||
    title.trim() === "" ||
    title.length > 128 ||
    typeof summary !== "string" ||
    summary.length > 2048 ||
    !Array.isArray(actions) ||
    actions.length === 0 ||
    actions.length > 32
  ) {
    return false;
  }
  const parameters = operation.parameters;
  if (parameters != null && parameters !== null && !parametersOk(parameters)) {
    return false;
  }
  for (const action of actions) {
    if (!actionShapeOk(action)) {
      return false;
    }
  }
  return true;
}

function parametersOk(parameters: unknown): boolean {
  if (!isPlainObject(parameters) || Object.keys(parameters).length > 64) {
    return false;
  }
  for (const name of Object.keys(parameters)) {
    if (!PARAMETER_NAME.test(name)) {
      return false;
    }
  }
  return true;
}

function actionShapeOk(action: unknown): boolean {
  if (!isPlainObject(action)) {
    return false;
  }
  const type = action.type;
  if (typeof type !== "string") {
    return false;
  }
  const allowed = deploymentActionKeys(type);
  return allowed !== null && !hasUnknownKeys(action, allowed);
}

function hasContainerOnlyAction(deployment: unknown): boolean {
  if (!isPlainObject(deployment) || !Array.isArray(deployment.operations)) {
    return false;
  }
  for (const operation of deployment.operations) {
    if (!isPlainObject(operation) || !Array.isArray(operation.actions)) {
      continue;
    }
    for (const action of operation.actions) {
      if (isPlainObject(action) && typeof action.type === "string" && CONTAINER_ONLY_ACTIONS.has(action.type)) {
        return true;
      }
    }
  }
  return false;
}

function deploymentActionKeys(type: string): Set<string> | null {
  switch (type) {
    case "debian.packages.install":
    case "debian.packages.install-bundle":
      return new Set(["type", "packages"]);
    case "debian.packages.ensure":
      return new Set(["type", "schemaVersion", "assets", "requirements"]);
    case "systemd.service.ensure":
      return new Set([
        "type",
        "id",
        "executable",
        "arguments",
        "workingDirectory",
        "environment",
        "writableData",
        "stopOnAppStop",
        "memoryMaxBytes",
        "cpuQuotaPercent",
        "tasksMax",
      ]);
    case "systemd.service.control":
      return new Set(["type", "unit", "operation"]);
    case "linux.module.load":
      return new Set(["type", "name", "parameters"]);
    case "linux.device.assign":
      return new Set(["type", "path", "binderfsResource", "name", "access"]);
    case "linux.bind-mount":
      return new Set(["type", "id", "source"]);
    case "linux.binderfs.ensure":
      return new Set(["type", "id", "devices"]);
    case "linux.lxc.ensure":
      return new Set([
        "type",
        "id",
        "rootfs",
        "init",
        "binderfsResource",
        "binderDevices",
        "memoryMaxBytes",
        "cpuQuotaPercent",
        "tasksMax",
        "stopOnAppStop",
      ]);
    case "linux.lxc.lifecycle":
      return new Set(["type", "id", "operation"]);
    default:
      return null;
  }
}

function parseNetwork(root: Record<string, unknown>, issues: string[]): NetworkParse {
  const raw = root.network;
  if (raw == null) {
    return NETWORK_ABSENT;
  }
  const counts = { proxy: 0, tun: 0 };
  if (!networkShapeOk(raw, counts)) {
    addIssue(issues, C.NETWORK_INVALID);
    return { present: true, valid: false, proxyCount: 0, tunCount: 0 };
  }
  return { present: true, valid: true, proxyCount: counts.proxy, tunCount: counts.tun };
}

function networkShapeOk(raw: unknown, counts: { proxy: number; tun: number }): boolean {
  if (
    !isPlainObject(raw) ||
    hasUnknownKeys(raw, new Set(["protocolVersion", "executables", "proxyProfiles", "tunProfiles"])) ||
    !integralEquals(raw.protocolVersion, 1)
  ) {
    return false;
  }
  const executableIds: string[] = [];
  if (!networkListOk(raw.executables, 8, executableIds, executableOk)) {
    return false;
  }
  const proxyIds: string[] = [];
  if (!profileListOk(raw.proxyProfiles, 16, proxyIds, true)) {
    return false;
  }
  const tunIds: string[] = [];
  if (!profileListOk(raw.tunProfiles, 16, tunIds, false)) {
    return false;
  }
  if (proxyIds.length === 0 && tunIds.length === 0) {
    return false;
  }
  const ids = new Set<string>();
  if (!addUnique(ids, executableIds) || !addUnique(ids, proxyIds) || !addUnique(ids, tunIds)) {
    return false;
  }
  if (!referencesExecutables(raw.proxyProfiles, executableIds) || !referencesExecutables(raw.tunProfiles, executableIds)) {
    return false;
  }
  counts.proxy = proxyIds.length;
  counts.tun = tunIds.length;
  return true;
}

function networkListOk(
  node: unknown,
  max: number,
  ids: string[],
  itemOk: (item: unknown) => boolean,
): boolean {
  if (node == null) {
    return true;
  }
  if (!Array.isArray(node) || node.length > max) {
    return false;
  }
  for (const item of node) {
    if (!itemOk(item)) {
      return false;
    }
    const id = (item as Record<string, unknown>).id;
    if (typeof id !== "string") {
      return false;
    }
    ids.push(id);
  }
  return true;
}

function profileListOk(node: unknown, max: number, ids: string[], proxy: boolean): boolean {
  return networkListOk(node, max, ids, proxy ? proxyProfileOk : tunProfileOk);
}

function executableOk(item: unknown): boolean {
  if (
    !isPlainObject(item) ||
    hasUnknownKeys(item, new Set(["id", "path", "sha256"])) ||
    Object.keys(item).length !== 3
  ) {
    return false;
  }
  const path = item.path;
  const digest = item.sha256;
  return (
    networkIdOk(item.id) &&
    typeof path === "string" &&
    path.length <= 512 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    NETWORK_PATH.test(path) &&
    relativeSegmentsOk(path) &&
    typeof digest === "string" &&
    SHA256.test(digest)
  );
}

function proxyProfileOk(item: unknown): boolean {
  if (
    !isPlainObject(item) ||
    hasUnknownKeys(item, new Set(["id", "executable", "http", "https", "socks", "bypass"]))
  ) {
    return false;
  }
  if (!networkIdOk(item.id) || !networkIdOk(item.executable)) {
    return false;
  }
  const endpoint =
    endpointOk(item.http) || endpointOk(item.https) || endpointOk(item.socks);
  if (
    !endpoint ||
    presentButInvalidEndpoint(item, "http") ||
    presentButInvalidEndpoint(item, "https") ||
    presentButInvalidEndpoint(item, "socks")
  ) {
    return false;
  }
  const bypass = item.bypass;
  if (bypass == null) {
    return true;
  }
  if (!Array.isArray(bypass) || bypass.length > 64) {
    return false;
  }
  const seen = new Set<string>();
  for (const rule of bypass) {
    if (typeof rule !== "string" || rule.length > 253 || seen.has(rule)) {
      return false;
    }
    seen.add(rule);
  }
  return true;
}

function presentButInvalidEndpoint(item: Record<string, unknown>, field: string): boolean {
  const node = item[field];
  return node != null && node !== null && !endpointOk(node);
}

function endpointOk(node: unknown): boolean {
  if (node == null) {
    return false;
  }
  if (!isPlainObject(node) || hasUnknownKeys(node, new Set(["host", "port"])) || Object.keys(node).length !== 2) {
    return false;
  }
  const host = node.host;
  const port = node.port;
  return (
    typeof host === "string" &&
    hostOk(host) &&
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

function tunProfileOk(item: unknown): boolean {
  if (
    !isPlainObject(item) ||
    hasUnknownKeys(item, new Set([
      "id",
      "executable",
      "arguments",
      "configuration",
      "interfaceName",
      "ipv4",
      "ipv6",
      "exitPolicy",
    ]))
  ) {
    return false;
  }
  const exit = item.exitPolicy;
  if (exit != null && exit !== null && exit !== "restore-previous") {
    return false;
  }
  if (!networkIdOk(item.id) || !networkIdOk(item.executable) || !tunArgumentsOk(item.arguments)) {
    return false;
  }
  const configuration = item.configuration;
  if (
    !isPlainObject(configuration) ||
    Object.keys(configuration).length !== 2 ||
    hasUnknownKeys(configuration, new Set(["source", "maxBytes"])) ||
    configuration.source !== "runtime-snapshot"
  ) {
    return false;
  }
  const maxBytes = configuration.maxBytes;
  if (
    typeof maxBytes !== "number" ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 1024 ||
    maxBytes > TUN_CONFIG_MAX_BYTES
  ) {
    return false;
  }
  const interfaceName = item.interfaceName;
  if (
    typeof interfaceName !== "string" ||
    !INTERFACE_NAME.test(interfaceName) ||
    interfaceName === "." ||
    interfaceName === ".."
  ) {
    return false;
  }
  return (
    item.ipv4 === true &&
    item.ipv6 === true &&
    typeof item.ipv4 === "boolean" &&
    typeof item.ipv6 === "boolean"
  );
}

function tunArgumentsOk(argumentsNode: unknown): boolean {
  if (!Array.isArray(argumentsNode) || argumentsNode.length > 64) {
    return false;
  }
  let placeholder = false;
  let bytes = 0;
  for (const argument of argumentsNode) {
    if (typeof argument !== "string" || argument.length > 4096 || hasControlChar(argument)) {
      return false;
    }
    if (argument.startsWith("/") || argument.includes("..")) {
      return false;
    }
    bytes += argument.length;
    if (bytes > 24 * 1024) {
      return false;
    }
    if (argument.includes("${config}") || argument.includes("{config}")) {
      placeholder = true;
    }
  }
  return placeholder;
}

function addUnique(ids: Set<string>, more: string[]): boolean {
  for (const id of more) {
    if (ids.has(id)) {
      return false;
    }
    ids.add(id);
  }
  return true;
}

function referencesExecutables(profiles: unknown, executableIds: string[]): boolean {
  if (profiles == null || !Array.isArray(profiles)) {
    return true;
  }
  for (const profile of profiles) {
    if (!isPlainObject(profile)) {
      return false;
    }
    const executable = profile.executable;
    if (typeof executable !== "string" || !executableIds.includes(executable)) {
      return false;
    }
  }
  return true;
}

function parseSidecars(
  root: Record<string, unknown>,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  issues: string[],
): void {
  const raw = root.sidecars;
  if (raw == null) {
    return;
  }
  if (!Array.isArray(raw)) {
    addIssue(issues, C.SIDECARS_INVALID);
    return;
  }
  const version = root.manifestVersion;
  const processManifest = integralEquals(version, 1) && appType === "process";
  if (!processManifest) {
    addIssue(issues, C.SIDECARS_INVALID);
    return;
  }
  if (raw.length > 32) {
    addIssue(issues, C.SIDECARS_INVALID);
    return;
  }
  const names = new Set<string>();
  let invalid = false;
  for (const item of raw) {
    if (!sidecarOk(item) || !isPlainObject(item) || names.has(String(item.name))) {
      invalid = true;
      break;
    }
    names.add(String(item.name));
  }
  if (raw.length > 0 && !processBackend(appType, runUsable, runType)) {
    invalid = true;
  }
  if (invalid) {
    addIssue(issues, C.SIDECARS_INVALID);
  }
}

function sidecarOk(item: unknown): boolean {
  if (!isPlainObject(item)) {
    return false;
  }
  const name = item.name;
  const executable = item.executable;
  return (
    typeof name === "string" &&
    SIDECAR_NAME.test(name) &&
    typeof executable === "string" &&
    safeRelativeExecutable(executable)
  );
}

function validatePermissionDependencies(
  root: Record<string, unknown>,
  permissions: Set<string>,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  nativeV1: boolean,
  providers: ProviderParse,
  deployment: DeploymentParse,
  network: NetworkParse,
  issues: string[],
): void {
  const process = processBackend(appType, runUsable, runType);
  let invalid = false;
  if (
    (permissions.has("native.tray") ||
      permissions.has("native.audio") ||
      permissions.has("native.audio.exclusive")) &&
    !process
  ) {
    invalid = true;
  }
  if (permissions.has("native.audio.exclusive") && !permissions.has("native.audio")) {
    invalid = true;
  }
  if (needsWayland(permissions) && !permissions.has("native.external-wayland")) {
    invalid = true;
  }
  if (permissions.has("native.external-wayland") && !process) {
    invalid = true;
  }
  if (permissions.has("native.external-wayland") && modeNative(root) && !nativeV1) {
    invalid = true;
  }
  if (
    providers.usable &&
    permissions.has("native.desktop-session") &&
    findProvider(providers.providers, DESKTOP_SESSION_PROVIDER) === null
  ) {
    invalid = true;
  }
  if (providers.usable && permissions.has("native.providers") && providers.providers.length === 0) {
    invalid = true;
  }
  if (permissions.has("native.system-deployment") && !deployment.present) {
    invalid = true;
  }
  if (hasNetworkPermission(permissions) && !network.present) {
    invalid = true;
  }
  if (invalid) {
    addIssue(issues, C.PERMISSIONS_INVALID);
  }
}

function validateProviderCoupling(
  permissions: Set<string>,
  providers: HostProvider[],
  deployment: DeploymentParse,
  network: NetworkParse,
  nativeV1: boolean,
  issues: string[],
): void {
  let invalid = providers.length > 0 && !permissions.has("native.providers");
  for (const provider of providers) {
    if (provider.id === DEPLOYMENT_PROVIDER && !deploymentProviderOk(provider, permissions, deployment)) {
      invalid = true;
    }
    if (
      provider.id === DESKTOP_SESSION_PROVIDER &&
      (provider.executable ||
        !setsEqual(provider.methods, new Set(["session.get"])) ||
        !permissions.has("native.desktop-session"))
    ) {
      invalid = true;
    }
    if (
      provider.id === WAYLAND_PROVIDER &&
      (provider.executable || !setsEqual(provider.methods, WAYLAND_METHODS) || !permissions.has("native.external-wayland"))
    ) {
      invalid = true;
    }
    if (provider.id === NETWORK_PROVIDER && (!network.present || !network.valid || !nativeV1)) {
      invalid = true;
    }
  }
  if (invalid) {
    addIssue(issues, C.PROVIDERS_INVALID);
  }
}

function deploymentProviderOk(
  provider: HostProvider,
  permissions: Set<string>,
  deployment: DeploymentParse,
): boolean {
  if (provider.executable) {
    return false;
  }
  const readOnly =
    !deployment.present && provider.methods.size === 1 && provider.methods.has("capabilities.get");
  const allowed = new Set([...DEPLOYMENT_METHODS, ...DEPLOYMENT_OPTIONAL_METHODS]);
  const declared =
    deployment.present &&
    deployment.valid &&
    permissions.has("native.system-deployment") &&
    containsAll(provider.methods, DEPLOYMENT_METHODS) &&
    isSubset(provider.methods, allowed);
  return readOnly || declared;
}

function validateDeploymentCoupling(
  root: Record<string, unknown>,
  permissions: Set<string>,
  providers: HostProvider[],
  deployment: DeploymentParse,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  nativeV1: boolean,
  issues: string[],
): void {
  const system = findProvider(providers, DEPLOYMENT_PROVIDER);
  const allowed = new Set([...DEPLOYMENT_METHODS, ...DEPLOYMENT_OPTIONAL_METHODS]);
  const methodsOk =
    system !== null &&
    !system.executable &&
    containsAll(system.methods, DEPLOYMENT_METHODS) &&
    isSubset(system.methods, allowed);
  const invalid =
    !processBackend(appType, runUsable, runType) ||
    (modeNative(root) && !nativeV1) ||
    !permissions.has("native.providers") ||
    !permissions.has("native.system-deployment") ||
    !methodsOk ||
    (nativeV1 && deployment.containerOnlyAction);
  if (invalid) {
    addIssue(issues, C.DEPLOYMENT_INVALID);
  }
}

function validateNetworkCoupling(
  permissions: Set<string>,
  providers: HostProvider[],
  network: NetworkParse,
  appType: string,
  runUsable: boolean,
  runType: string | null,
  nativeV1: boolean,
  issues: string[],
): void {
  const provider = findProvider(providers, NETWORK_PROVIDER);
  const methodsExact =
    provider !== null && !provider.executable && setsEqual(provider.methods, NETWORK_METHODS);
  const profilesMatch =
    (network.proxyCount === 0 || permissions.has("native.system-proxy")) &&
    (network.tunCount === 0 || permissions.has("native.tun")) &&
    (!permissions.has("native.system-proxy") || network.proxyCount > 0) &&
    (!permissions.has("native.tun") || network.tunCount > 0);
  const invalid =
    !processBackend(appType, runUsable, runType) ||
    !nativeV1 ||
    !permissions.has("native.providers") ||
    !permissions.has("native.network") ||
    !methodsExact ||
    !profilesMatch;
  if (invalid) {
    addIssue(issues, C.NETWORK_INVALID);
  }
}

function needsWayland(permissions: Set<string>): boolean {
  return (
    permissions.has("native.external-wayland.network") ||
    permissions.has("native.external-wayland.clipboard.read") ||
    permissions.has("native.external-wayland.clipboard.write") ||
    permissions.has("native.external-wayland.gpu")
  );
}

function hasNetworkPermission(permissions: Set<string>): boolean {
  return (
    permissions.has("native.network") ||
    permissions.has("native.system-proxy") ||
    permissions.has("native.tun")
  );
}

function findProvider(providers: HostProvider[], id: string): HostProvider | null {
  for (const provider of providers) {
    if (provider.id === id) {
      return provider;
    }
  }
  return null;
}

function modeNative(root: Record<string, unknown>): boolean {
  const execution = root.execution;
  if (!isPlainObject(execution)) {
    return false;
  }
  return execution.mode === "native";
}

function dataPersistent(root: Record<string, unknown>): boolean {
  const data = root.data;
  if (!isPlainObject(data)) {
    return false;
  }
  return data.persistent === true;
}

function forbidsAgentOwnedEnv(root: Record<string, unknown>): boolean {
  const run = root.run;
  if (!isPlainObject(run)) {
    return false;
  }
  const env = run.env;
  if (!isPlainObject(env)) {
    return false;
  }
  for (const name of Object.keys(env)) {
    if (AGENT_OWNED_ENV.has(name)) {
      return true;
    }
  }
  return false;
}

function processBackend(appType: string, runUsable: boolean, runType: string | null): boolean {
  return appType === "process" && runUsable && runType === "process";
}

function integralEquals(value: unknown, expected: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value === expected;
}

function networkIdOk(node: unknown): boolean {
  return typeof node === "string" && node.length <= 64 && NETWORK_ID.test(node);
}

function hostOk(host: string): boolean {
  if (host.length === 0 || host.length > 253 || host !== host.trim()) {
    return false;
  }
  for (let index = 0; index < host.length; index++) {
    const character = host.charCodeAt(index);
    if (character <= 0x20 || host[index] === "/" || host[index] === "@" || host[index] === "?" || host[index] === "#") {
      return false;
    }
  }
  return true;
}

function safeProviderExecutable(executable: unknown): boolean {
  if (typeof executable !== "string") {
    return false;
  }
  return (
    executable.length > 0 &&
    executable.length <= 1024 &&
    !executable.startsWith("/") &&
    !executable.includes("\\") &&
    !executable.includes("\0") &&
    relativeSegmentsOk(executable)
  );
}

function safeRelativeExecutable(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 512 &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.includes(":") &&
    !hasControlChar(value) &&
    relativeSegmentsOk(value)
  );
}

function relativeSegmentsOk(value: string): boolean {
  for (const segment of value.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return false;
    }
  }
  return true;
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const character = value.charCodeAt(index);
    if (character <= 0x1f || character === 0x7f) {
      return true;
    }
  }
  return false;
}

function hasUnknownKeys(object: Record<string, unknown>, allowed: Set<string>): boolean {
  for (const name of Object.keys(object)) {
    if (!allowed.has(name)) {
      return true;
    }
  }
  return false;
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const value of a) {
    if (!b.has(value)) {
      return false;
    }
  }
  return true;
}

function containsAll(haystack: Set<string>, required: Set<string>): boolean {
  for (const item of required) {
    if (!haystack.has(item)) {
      return false;
    }
  }
  return true;
}

function isSubset(haystack: Set<string>, allowed: Set<string>): boolean {
  for (const item of haystack) {
    if (!allowed.has(item)) {
      return false;
    }
  }
  return true;
}