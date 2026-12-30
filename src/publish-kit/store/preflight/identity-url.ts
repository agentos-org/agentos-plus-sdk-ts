/**
 * 可选 identity URL 字段规则，与商店 Web 提交表单
 * `app-submit-form.tsx` 中 `isValidHttpUrl` / `isOptionalUrlFieldValid` 一致。
 */
export const IDENTITY_URL_MAX_LENGTH = 500;

/** 与 Web `isValidHttpUrl` 一致：须以 http(s):// 开头且可被 URL 解析、含 hostname */
export function isValidHttpUrl(value: string): boolean {
  const trimmedValue = value.trim();
  if (!/^https?:\/\/.+/i.test(trimmedValue)) {
    return false;
  }
  try {
    const url = new URL(trimmedValue);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export type OptionalIdentityHttpUrlIssue =
  | { ok: true }
  | { ok: false; message: string };

/**
 * 留空通过；有内容时校验长度与 http(s) URL 格式（官网 / 隐私政策等与 Web 表单项相同）。
 */
export function validateOptionalIdentityHttpUrl(value: string | undefined): OptionalIdentityHttpUrlIssue {
  const normalizedValue = value?.trim() ?? "";
  if (!normalizedValue) {
    return { ok: true };
  }
  if (normalizedValue.length > IDENTITY_URL_MAX_LENGTH) {
    return {
      ok: false,
      message: `网址不能超过 ${IDENTITY_URL_MAX_LENGTH} 个字符`,
    };
  }
  if (!isValidHttpUrl(normalizedValue)) {
    return {
      ok: false,
      message: "请输入以 http:// 或 https:// 开头的有效网址",
    };
  }
  return { ok: true };
}