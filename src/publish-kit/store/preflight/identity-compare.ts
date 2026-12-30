/** 与后端 normalizeAppName 一致：trim + NFC */
export function normalizeAppName(value: string): string {
  return value.trim().normalize("NFC");
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u9FFF\uF900-\uFAFF]/.test(text);
}

/** 预检锁定名称：中文名称可忽略空格差异（如「应用 111」与「应用111」） */
export function appNamesEqualForLock(left: string, right: string): boolean {
  const a = normalizeAppName(left);
  const b = normalizeAppName(right);
  if (a === b) {
    return true;
  }
  if (!hasCjk(a) || !hasCjk(b)) {
    return false;
  }
  return a.replace(/\s/g, "") === b.replace(/\s/g, "");
}