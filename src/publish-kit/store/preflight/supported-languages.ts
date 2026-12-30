/** 与开发者控制台提交表单 {@link languageOptions} 一致 */
export const SUPPORTED_LANGUAGE_VALUES = ["English", "中文"] as const;

export type SupportedLanguageValue = (typeof SUPPORTED_LANGUAGE_VALUES)[number];

const CHINESE_ALIASES = /^(中文|简体中文|Chinese)$/i;

/** 将单个语言 token 规范为允许值；未知 token 返回 null */
export function canonicalizeSupportedLanguageToken(token: string): SupportedLanguageValue | null {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed === "English") {
    return "English";
  }
  if (CHINESE_ALIASES.test(trimmed)) {
    return "中文";
  }
  return null;
}

export type ParsedSupportedLanguages =
  | { ok: true; values: SupportedLanguageValue[]; serialized: string }
  | { ok: false; reason: "empty" }
  | { ok: false; reason: "invalid"; invalidTokens: string[] };

/** 解析 API 使用的逗号分隔支持语言字符串 */
export function parseSupportedLanguagesString(raw: string | null | undefined): ParsedSupportedLanguages {
  const text = raw?.trim() ?? "";
  if (!text) {
    return { ok: false, reason: "empty" };
  }

  const tokens = text
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: false, reason: "empty" };
  }

  const invalidTokens: string[] = [];
  const values: SupportedLanguageValue[] = [];

  for (const token of tokens) {
    const canonical = canonicalizeSupportedLanguageToken(token);
    if (!canonical) {
      invalidTokens.push(token);
      continue;
    }
    if (!values.includes(canonical)) {
      values.push(canonical);
    }
  }

  if (invalidTokens.length > 0) {
    return { ok: false, reason: "invalid", invalidTokens };
  }

  return { ok: true, values, serialized: serializeSupportedLanguages(values) };
}

export function serializeSupportedLanguages(values: readonly SupportedLanguageValue[]): string {
  return values.join(", ");
}