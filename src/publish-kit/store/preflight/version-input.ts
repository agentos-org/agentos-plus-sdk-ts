import { compareVersions, normalizeVersion } from "./version-compare.js";

/** 与开发者控制台 agent-os-version.validateAgentOsVersionInput 对齐 */
export function validateSubmitVersionFormat(version: string): string | null {
  const trimmed = version.trim();
  if (!trimmed) {
    return "请输入版本号";
  }
  if (!/^[\d.]+$/.test(trimmed)) {
    return "版本号仅可包含数字和小数点";
  }
  if (trimmed.endsWith(".")) {
    return "版本号仅可包含数字和小数点，不允许以小数点结尾";
  }
  if (trimmed.startsWith(".") || trimmed.includes("..")) {
    return "版本号格式不正确";
  }
  if (trimmed.split(".").length > 3) {
    return "版本号最多包含三段数字";
  }
  return null;
}

/** 与后端 AgentOsVersionFormatter / 前端 normalizeAgentOsVersionInput 对齐 */
export function normalizeSubmitVersion(value: string): string {
  const formatError = validateSubmitVersionFormat(value);
  if (formatError) {
    throw new Error(formatError);
  }

  let normalized = value.trim();
  if (normalized.toLowerCase().startsWith("v")) {
    normalized = normalized.slice(1).trim();
  }

  if (!normalized.includes(".")) {
    const digits = normalized.replace(/\D/g, "");
    const major = Number.parseInt(digits, 10);
    return `${major}.0.0`;
  }

  const parts = normalized.split(".");
  const major = parseSegment(parts, 0);
  const minor = parseSegment(parts, 1);
  const patch = parseSegment(parts, 2);
  return `${major}.${minor}.${patch}`;
}

function parseSegment(parts: string[], index: number): number {
  if (index >= parts.length || !parts[index]?.trim()) {
    return 0;
  }
  const digits = parts[index].replace(/\D/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

export function submitVersionEquals(left: string, right: string): boolean {
  try {
    return normalizeSubmitVersion(left) === normalizeSubmitVersion(right);
  } catch {
    return normalizeVersion(left) === normalizeVersion(right);
  }
}

export function isSubmitVersionGreaterThan(left: string, right: string): boolean {
  const a = normalizeSubmitVersion(left);
  const b = normalizeSubmitVersion(right);
  return compareVersions(a, b) > 0;
}