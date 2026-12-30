import { InstallerValidationErrorCode } from "./installer-validation-codes.js";

export type InstallerValidationLocale = "zh" | "en";

export type InstallerValidationMessageContext = {
  locale: InstallerValidationLocale;
  platformSlot?: string;
};

/** 本地预审 / 摘要：标明是哪个安装包槽位（尤其 AgentOS 双架构） */
export function installerSlotScopeLabel(
  platformSlot: string | undefined,
  locale: InstallerValidationLocale = "zh",
): string {
  switch (platformSlot) {
    case "LINUX_ARM64":
      return locale === "zh" ? "AgentOS arm64 安装包" : "AgentOS arm64 installer";
    case "LINUX_X64":
      return locale === "zh" ? "AgentOS x64 安装包" : "AgentOS x64 installer";
    case "MAC_ARM64":
      return locale === "zh" ? "macOS 安装包" : "macOS installer";
    case "WINDOWS_X64":
      return locale === "zh" ? "Windows 安装包" : "Windows installer";
    default:
      return locale === "zh" ? "安装包" : "Installer package";
  }
}

export function formatInstallerScopedMessage(
  body: string,
  platformSlot: string | undefined,
  locale: InstallerValidationLocale = "zh",
): string {
  const scope = installerSlotScopeLabel(platformSlot, locale);
  return `${scope}：${body}`;
}

function expectedArchLabel(platformSlot: string | undefined, locale: InstallerValidationLocale): string {
  if (platformSlot === "LINUX_X64" || platformSlot === "WINDOWS_X64") {
    return "x64";
  }
  if (platformSlot === "LINUX_ARM64" || platformSlot === "MAC_ARM64") {
    return "arm64";
  }
  return locale === "zh" ? "当前架构" : "the selected slot";
}

function mainBinaryNotFoundMessage(platformSlot: string | undefined, locale: InstallerValidationLocale): string {
  if (platformSlot === "MAC_ARM64") {
    return locale === "zh" ? "压缩包中未找到 .app 文件" : "No .app bundle found in the archive";
  }
  if (platformSlot === "WINDOWS_X64") {
    return locale === "zh" ? "压缩包中未找到 .exe 文件" : "No .exe file found in the archive";
  }
  return locale === "zh"
    ? "压缩包中未找到符合平台要求的安装内容"
    : "Required installer payload was not found in the archive";
}

function localizeArchMismatch(ctx: InstallerValidationMessageContext): string {
  const arch = expectedArchLabel(ctx.platformSlot, ctx.locale);
  return ctx.locale === "zh"
    ? `agt 包内架构须为 ${arch}，与当前上传架构不一致`
    : `architecture in the .agt package must be ${arch} for this slot`;
}

const STATIC_MESSAGES: Record<
  string,
  { zh: string; en: string } | ((ctx: InstallerValidationMessageContext) => string)
> = {
  [InstallerValidationErrorCode.BUNDLE_ID_MISSING]: {
    zh: "agt 包内 app.json 未填写 Bundle ID",
    en: "app.json in the .agt package is missing Bundle ID",
  },
  [InstallerValidationErrorCode.BUNDLE_ID_INVALID]: {
    zh: "agt 包内 bundleId 须为非空字符串，且为合法反向域名（小写后 ≤253，至少两段）",
    en: "bundleId must be a non-empty string in reverse-DNS form (lowercased, ≤253 chars, at least two labels)",
  },
  [InstallerValidationErrorCode.BUNDLE_ID_MISMATCH]: {
    zh: "应用商店的 Bundle ID 与 agt 包内 Bundle ID 不一致",
    en: "The store app's Bundle ID does not match the Bundle ID in the .agt package",
  },
  [InstallerValidationErrorCode.STORE_BUNDLE_ID_MISSING]: {
    zh: "商店应用未配置 Bundle ID，无法与 agt 包比对",
    en: "The store app has no Bundle ID, so the .agt package cannot be compared",
  },
  [InstallerValidationErrorCode.ARCH_MISSING]: {
    zh: "agt 包内 app.json 缺少 architecture",
    en: "app.json in the .agt package is missing architecture",
  },
  [InstallerValidationErrorCode.ARCH_INVALID]: {
    zh: "agt 包内 architecture 须为 arm64、x64 或 any",
    en: "architecture must be arm64, x64, or any",
  },
  [InstallerValidationErrorCode.ARCH_INVALID_ARM64]: {
    zh: "agt 包内 architecture 须为 arm64、x64 或 any",
    en: "architecture must be arm64, x64, or any",
  },
  [InstallerValidationErrorCode.ARCH_INVALID_X64]: {
    zh: "agt 包内 architecture 须为 arm64、x64 或 any",
    en: "architecture must be arm64, x64, or any",
  },
  [InstallerValidationErrorCode.ARCH_NOT_STRING]: {
    zh: "agt 包内 architecture 须为字符串",
    en: "architecture in the .agt package must be a string",
  },
  [InstallerValidationErrorCode.ARCH_MISMATCH]: localizeArchMismatch,
  [InstallerValidationErrorCode.APP_TYPE_MISSING]: {
    zh: "agt 包内 app.json 缺少 appType",
    en: "app.json in the .agt package is missing appType",
  },
  [InstallerValidationErrorCode.APP_TYPE_INVALID]: {
    zh: "agt 包内 appType 须为 process 或 url",
    en: "appType must be process or url",
  },
  [InstallerValidationErrorCode.APP_TYPE_NOT_STRING]: {
    zh: "agt 包内 appType 须为字符串",
    en: "appType in the .agt package must be a string",
  },
  [InstallerValidationErrorCode.APP_JSON_MALFORMED]: {
    zh: "agt 包内 app.json 格式不正确",
    en: "app.json in the .agt package is not valid JSON",
  },
  [InstallerValidationErrorCode.APP_JSON_DUPLICATE_KEY]: {
    zh: "agt 包内 app.json 含重复的 JSON 键",
    en: "app.json contains duplicate JSON object keys",
  },
  [InstallerValidationErrorCode.AGT_UNSAFE_PATH]: {
    zh: "agt 包内成员路径不安全（不得以 / 开头、不得含 .. 或控制字符）",
    en: "An entry path in the .agt archive is unsafe (no leading /, no .., no control characters)",
  },
  [InstallerValidationErrorCode.KIND_INVALID]: {
    zh: "agt 包内 app.json 的 kind 仅支持 application",
    en: "kind in app.json inside the .agt package only supports \"application\"",
  },
  [InstallerValidationErrorCode.NAME_MISSING]: {
    zh: "agt 包内 app.json 缺少 name",
    en: "app.json in the .agt package is missing name",
  },
  [InstallerValidationErrorCode.NAME_INVALID]: {
    zh: "agt 包内 name 须为非空字符串",
    en: "name in the .agt package must be a non-empty string",
  },
  [InstallerValidationErrorCode.VERSION_MISSING]: {
    zh: "agt 包内 app.json 缺少 version",
    en: "app.json in the .agt package is missing version",
  },
  [InstallerValidationErrorCode.VERSION_INVALID]: {
    zh: "agt 包内 version 须为非空字符串",
    en: "version in the .agt package must be a non-empty string",
  },
  [InstallerValidationErrorCode.MANIFEST_FIELD_TYPE]: {
    zh: "name_zh、description、description_zh 填写的内容只能为 null 或者字符串",
    en: "name_zh, description, and description_zh must be null or a string",
  },
  [InstallerValidationErrorCode.MANIFEST_OBJECT_INVALID]: {
    zh: "agt 包内 app.json 的 open、run、frontend、rpc 等字段须为 JSON 对象",
    en: "Fields in app.json inside the .agt package such as open, run, frontend and rpc must be JSON objects",
  },
  [InstallerValidationErrorCode.URL_ARCH_MUST_BE_ANY]: {
    zh: "url 包 architecture 须为 any",
    en: "For appType url, architecture must be any",
  },
  [InstallerValidationErrorCode.MANIFEST_ADVANCED_NOT_ALLOWED]: {
    zh: "高级字段已改为按字段返回错误，不再使用这一汇总码",
    en: "Advanced fields now report field-specific codes. This summary code is no longer returned.",
  },
  [InstallerValidationErrorCode.PERMISSIONS_INVALID]: {
    zh: "permissions 须为字符串数组（每项去空格后非空、不超过 128）",
    en: "permissions must be an array of strings (trimmed, non-empty, at most 128)",
  },
  [InstallerValidationErrorCode.PROVIDERS_INVALID]: {
    zh: "providers 须为数组（≤32 项，每项含 id、methods，methods 必须是带点的命名空间格式），仅 process 包可用，需要 native.providers",
    en: "providers must be an array (≤32 entries with id and methods, each method must use a dotted namespace format) on a process package, with native.providers",
  },
  [InstallerValidationErrorCode.DEPLOYMENT_INVALID]: {
    zh: "deployment 须为对象。所需权限：native.providers、native.system-deployment；内置 Provider：system-deployment",
    en: "deployment must be an object. Required permissions: native.providers and native.system-deployment. Built-in Provider: system-deployment.",
  },
  [InstallerValidationErrorCode.NETWORK_INVALID]: {
    zh: "network 须为对象，仅限以 desktop-user 身份原生运行的 process 包。所需权限：native.providers、native.network；内置 Provider：network",
    en: "network must be an object on a process package running natively as desktop-user. Required permissions: native.providers and native.network. Built-in Provider: network.",
  },
  [InstallerValidationErrorCode.SIDECARS_INVALID]: {
    zh: "sidecars 须为数组（≤32 项，每项含 name、executable），仅 manifest v1 的 process 包可用",
    en: "sidecars must be an array (≤32 entries with name and executable) on a manifest v1 process package",
  },
  [InstallerValidationErrorCode.OPEN_MISSING]: {
    zh: "kind 为 application（或未声明 kind）的 agt 包缺少 open 配置",
    en: "An .agt package whose kind is application (or not set) is missing the open section",
  },
  [InstallerValidationErrorCode.OPEN_MODE_MISSING]: {
    zh: "open.mode 必填（window / workspace / browser）",
    en: "open.mode is required (window, workspace, or browser)",
  },
  [InstallerValidationErrorCode.OPEN_MODE_INVALID]: {
    zh: "open.mode 须为 window、workspace 或 browser",
    en: "open.mode must be window, workspace, or browser",
  },
  [InstallerValidationErrorCode.OPEN_TITLEBAR_INVALID]: {
    zh: "open.titleBar 须为 system 或 overlay",
    en: "open.titleBar must be system or overlay",
  },
  [InstallerValidationErrorCode.OPEN_URL_MISSING]: {
    zh: "url 包缺少 open.url",
    en: "url packages require open.url",
  },
  [InstallerValidationErrorCode.OPEN_URL_INVALID]: {
    zh: "open.url 须为合法的 HTTP(S) 地址",
    en: "open.url must be a valid HTTP(S) URL",
  },
  [InstallerValidationErrorCode.OPEN_MULTI_INSTANCE_FORBIDDEN]: {
    zh: "execution.native v1 不允许 open.multiInstance 为 true",
    en: "open.multiInstance cannot be true for execution.native v1",
  },
  [InstallerValidationErrorCode.OPEN_DIMENSION_INVALID]: {
    zh: "open.defaultWidth、open.minWidth 须为 1~2400 的整数 number，open.defaultHeight、open.minHeight 须为 1~1800 的整数 number，均不接受字符串",
    en: "open.defaultWidth and open.minWidth must be integer numbers from 1 to 2400; open.defaultHeight and open.minHeight must be integer numbers from 1 to 1800 (strings are not accepted)",
  },
  [InstallerValidationErrorCode.RUN_REQUIRED]: {
    zh: "process 包缺少 run 配置",
    en: "process packages require a run section",
  },
  [InstallerValidationErrorCode.RUN_TYPE_MISSING]: {
    zh: "run.type 必填",
    en: "run.type is required",
  },
  [InstallerValidationErrorCode.RUN_TYPE_INVALID]: {
    zh: "run.type 须为 process 或 static 字面量",
    en: "run.type must be the literal process or static",
  },
  [InstallerValidationErrorCode.RUN_ENTRY_REQUIRED]: {
    zh: "process 包 run.entry 必填",
    en: "run.entry is required for process packages",
  },
  [InstallerValidationErrorCode.RUN_ENTRY_INVALID]: {
    zh: "run.entry 须为安全相对路径（不以 / 开头、不含 ..、\\、:，长度 ≤512）",
    en: "run.entry must be a safe relative path (no leading /, no .., backslashes, or colons; ≤512 chars)",
  },
  [InstallerValidationErrorCode.RUN_PORT_INVALID]: {
    zh: "run.port 须为整数 number（不接受字符串或小数）",
    en: "run.port must be an integer number (not a string or decimal)",
  },
  [InstallerValidationErrorCode.RUN_HEALTHCHECK_INVALID]: {
    zh: "run.healthCheck 须为字符串",
    en: "run.healthCheck must be a string",
  },
  [InstallerValidationErrorCode.RUN_HEALTH_CHECK_STATUS_CODES_INVALID]: {
    zh: "run.healthCheckStatusCodes 元素须为 200~599 的不重复整数",
    en: "healthCheckStatusCodes must be unique integers from 200 to 599",
  },
  [InstallerValidationErrorCode.RUN_READY_TIMEOUT_INVALID]: {
    zh: "run.readyTimeout 须为整数 number",
    en: "run.readyTimeout must be an integer number",
  },
  [InstallerValidationErrorCode.RUN_AUTOSTART_INVALID]: {
    zh: "run.autoStart 须为 boolean（不接受 \"false\" / 0 / 1 代替）",
    en: "run.autoStart must be a JSON boolean",
  },
  [InstallerValidationErrorCode.RUN_ENV_INVALID]: {
    zh: "run.env 须为对象，且键值均为 string",
    en: "run.env must be an object with string values",
  },
  [InstallerValidationErrorCode.URL_FORBIDS_RUN]: {
    zh: "url 包不得声明顶层 run 字段，即使其值为 null",
    en: "url packages must not declare a top-level run key, even if its value is null",
  },
  [InstallerValidationErrorCode.URL_FORBIDS_FRONTEND]: {
    zh: "url 包不得声明顶层 frontend 字段，即使其值为 null",
    en: "url packages must not declare a top-level frontend key, even if its value is null",
  },
  [InstallerValidationErrorCode.URL_FORBIDS_RPC]: {
    zh: "url 包不得声明顶层 rpc 字段，即使其值为 null",
    en: "url packages must not declare a top-level rpc key, even if its value is null",
  },
  [InstallerValidationErrorCode.FRONTEND_ENTRY_INVALID]: {
    zh: "frontend.entry 须满足（与 AgentOS 一致）：\n- 非空路径，可为 / 或 index.html（可不写前导 /）；\n- 不能以 // 开头；\n- 不能含 \\、..、?、# 或控制字符；\n- 长度不超过 2048",
    en: "frontend.entry must match AgentOS:\n- non-empty route path (/ or index.html without a leading / is OK);\n- must not start with //;\n- no backslash, .., ?, #, or control characters;\n- at most 2048 characters",
  },
  [InstallerValidationErrorCode.RPC_INVALID]: {
    zh: "rpc:\n- protocol 必须是字面量 opentool；\n- version 必须是整数 2；\n- discovery 可以不写，写了只能是 static 或 runtime；\n- basePath 可以不写，写了须符合 AgentOS 安全路径规则（可为 /，段为字母数字与 ._~-，长度 ≤512）",
    en: "rpc:\n- protocol must be the literal opentool;\n- version must be the integer 2;\n- discovery may be omitted; if set, it must be static or runtime;\n- basePath may be omitted; if set, it must match AgentOS safe path rules (/ alone is OK; segments use URL path chars; at most 512 characters)",
  },
  [InstallerValidationErrorCode.RPC_PROCESS_ONLY]: {
    zh: "仅 process 包可以使用 rpc.discovery=runtime 或非空的 systemMethods；url 包不得出现 rpc 字段（写成 null 也算出现）",
    en: "Only process packages may set rpc.discovery to runtime or declare non-empty systemMethods; url packages must not declare the rpc field at all (even if its value is null)",
  },
  [InstallerValidationErrorCode.EXECUTION_INVALID]: {
    zh: "execution 可不写（视为 container）。写了必须是对象，且 mode 必填，只能是 container 或 native；native 需要 process 包且 run.type 为 process",
    en: "execution may be omitted (container). If present it must be an object whose mode is container or native. native requires a process package with run.type process.",
  },
  [InstallerValidationErrorCode.EXECUTION_NATIVE_INVALID]: {
    zh: "execution.native 只能在 mode 为 native 时出现，且须为 v1 封闭对象（version 1、identity desktop-user、scope agentos-account）。v1 还要求 data.persistent 为 true，且不能覆盖 AgentOS 保留环境变量",
    en: "execution.native is allowed only when mode is native, and must be the closed v1 object (version 1, identity desktop-user, scope agentos-account). v1 also requires data.persistent true and must not override AgentOS-owned environment variables.",
  },
  [InstallerValidationErrorCode.DATA_INVALID]: {
    zh: "data 须为对象，persistent / deleteOnUninstall 若存在须为 boolean",
    en: "data must be an object; persistent and deleteOnUninstall, if present, must be booleans",
  },
  [InstallerValidationErrorCode.PROCESS_FRONTEND_REQUIRED]: {
    zh: "appType 为 process 的包（manifestVersion 1）缺少合法的 frontend.entry",
    en: "A process package (manifestVersion 1) is missing a valid frontend.entry",
  },
  [InstallerValidationErrorCode.PROCESS_CONTRACT_INVALID]: {
    zh: "appType 为 process 时需满足：\n- run.type 必须为“process”；\n- run.port 必须为 1~65535 的整数；\n- run.autoStart 可为布尔值 false 或不写（不写视为 false），字符串 \"false\" 不允许",
    en: "When appType is process:\n- run.type must be \"process\";\n- run.port must be an integer from 1 to 65535;\n- run.autoStart must be the boolean false or be omitted (omitted means false); the string \"false\" is not allowed",
  },
  [InstallerValidationErrorCode.URL_CONTRACT_INVALID]: {
    zh: "appType 为 url 的包（manifestVersion 1）须同时满足：open.mode 为 window 或 workspace，且 open.url 为合法的 HTTP(S) 地址",
    en: "A url package (manifestVersion 1) must satisfy all of: open.mode is window or workspace, and open.url is a valid HTTP(S) URL",
  },
  [InstallerValidationErrorCode.AGT_READ_LIMIT]: {
    zh: "校验读取安装包数据量已达上限",
    en: "Validation stopped because the read limit was reached",
  },
  [InstallerValidationErrorCode.ENTRY_NOT_FOUND]: {
    zh: "run.entry 指向的文件未在包内找到",
    en: "run.entry file was not found in the package",
  },
  [InstallerValidationErrorCode.SIDECAR_NOT_FOUND]: {
    zh: "sidecar 可执行文件未在包内找到",
    en: "A sidecar executable was not found in the package",
  },
  [InstallerValidationErrorCode.MANIFEST_VERSION_MISSING]: {
    zh: "agt 包内 app.json 缺少 manifestVersion",
    en: "app.json in the .agt package is missing manifestVersion",
  },
  [InstallerValidationErrorCode.MANIFEST_VERSION_INVALID]: {
    zh: "agt 包内 manifestVersion 须为整数 1",
    en: "manifestVersion in the .agt package must be the integer 1",
  },
  [InstallerValidationErrorCode.MAIN_BINARY_NOT_FOUND]: (ctx) =>
    mainBinaryNotFoundMessage(ctx.platformSlot, ctx.locale),
  [InstallerValidationErrorCode.UNREADABLE]: {
    zh: "无法读取或解析安装包",
    en: "Installer package is unreadable",
  },
  [InstallerValidationErrorCode.APP_JSON_NOT_FOUND]: {
    zh: "agt 包内未找到 app.json",
    en: "app.json was not found in the .agt package",
  },
  [InstallerValidationErrorCode.TIMEOUT]: {
    zh: "校验超时",
    en: "Validation timed out",
  },
  [InstallerValidationErrorCode.QUEUE_FULL]: {
    zh: "校验队列繁忙，请稍后重试",
    en: "Validation queue is busy; try again later",
  },
  [InstallerValidationErrorCode.REQUIRED]: {
    zh: "agt 包校验未完成，请删除后重新上传以比对 Bundle ID",
    en: "Re-upload the .agt package to run Bundle ID verification.",
  },
  [InstallerValidationErrorCode.IO_ERROR]: {
    zh: "读取安装包失败，请稍后重试",
    en: "Failed to read the installer; try again later",
  },
  [InstallerValidationErrorCode.TOO_LARGE]: {
    zh: "安装包超过允许的大小上限",
    en: "Installer exceeds the maximum allowed size",
  },
};

export function localizeInstallerValidationErrorCode(
  code: string,
  ctx: InstallerValidationMessageContext = { locale: "zh" },
): string {
  const trimmed = code.trim();
  const entry = STATIC_MESSAGES[trimmed];
  if (typeof entry === "function") {
    return entry(ctx);
  }
  if (entry) {
    return ctx.locale === "zh" ? entry.zh : entry.en;
  }
  return ctx.locale === "zh" ? "安装包校验未通过" : "Installer validation failed";
}
