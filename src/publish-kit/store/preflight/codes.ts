/** 与后端 {@link PublishApiErrorCodes} / {@link PublishApiErrorMapper} 对齐 */
export const PublishApiErrorCodes = {
  APP_NOT_FOUND: "APP_NOT_FOUND",
  DEVELOPER_PROFILE_INCOMPLETE: "DEVELOPER_PROFILE_INCOMPLETE",
  BUNDLE_ID_CONFLICT: "BUNDLE_ID_CONFLICT",
  BUNDLE_ID_INVALID: "BUNDLE_ID_INVALID",
  VERSION_ALREADY_USED: "VERSION_ALREADY_USED",
  VERSION_TOO_LOW: "VERSION_TOO_LOW",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  IDENTITY_REQUIRED: "IDENTITY_REQUIRED",
  SCREENSHOT_SIZE_EXCEEDED: "SCREENSHOT_SIZE_EXCEEDED",
} as const;

export type PublishApiErrorCode = (typeof PublishApiErrorCodes)[keyof typeof PublishApiErrorCodes];

/** 按后端 message 文案映射稳定 code（与 PublishApiErrorMapper.mapMessage 一致） */
export function codeForBackendMessage(message: string): PublishApiErrorCode | string {
  if (message.includes("Bundle ID 已存在")) {
    return PublishApiErrorCodes.BUNDLE_ID_CONFLICT;
  }
  if (message.includes("Bundle ID 后缀格式不正确") || message.includes("Bundle ID 不能超过")) {
    return PublishApiErrorCodes.BUNDLE_ID_INVALID;
  }
  if (message.includes("已使用，不可重复使用")) {
    return PublishApiErrorCodes.VERSION_ALREADY_USED;
  }
  if (message.includes("新版本号必须大于上一版本")) {
    return PublishApiErrorCodes.VERSION_TOO_LOW;
  }
  if (message.includes("首次提交须附带完整应用资料")) {
    return PublishApiErrorCodes.IDENTITY_REQUIRED;
  }
  if (message.includes("应用截图大小不能超过")) {
    return PublishApiErrorCodes.SCREENSHOT_SIZE_EXCEEDED;
  }
  if (isValidationFailedMessage(message)) {
    return PublishApiErrorCodes.VALIDATION_FAILED;
  }
  return PublishApiErrorCodes.VALIDATION_FAILED;
}

function isValidationFailedMessage(message: string): boolean {
  return (
    message.includes("请输入版本号") ||
    message.includes("版本号仅可包含数字和小数点") ||
    message.includes("版本号格式不正确") ||
    message.includes("版本号最多包含三段数字") ||
    message.includes("请输入应用名称") ||
    message.includes("应用名称最多显示") ||
    message.includes("中文别名最多显示") ||
    message.includes("请选择应用分类") ||
    message.includes("请输入英文描述") ||
    message.includes("请上传应用图标") ||
    message.includes("请至少上传一张应用截图") ||
    message.includes("请选择支持语言") ||
    message.includes("支持语言仅允许 English、中文") ||
    message.includes("提交新版本时请填写更新说明") ||
    message.includes("请至少上传一个平台的安装包") ||
    message.includes("请至少提交一个平台") ||
    message.includes("请选择最低支持 AgentOS 版本") ||
    message.includes("请上传安装包") ||
    message.includes("请至少上传一个 AgentOS 架构安装包") ||
    message.includes("请填写 Web 部署地址") ||
    message.includes("Web 部署地址不能超过") ||
    message.includes("同一提交中不能重复提交同一平台") ||
    message.includes("zip 内未找到") ||
    message.includes("所选 AgentOS 版本不可用")
  );
}