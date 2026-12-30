/** 与后端应用版本比较一致：前两段按整数比较，第三段按小数位从左到右比较 */
export function compareVersions(left: string, right: string): number {
  const leftParts = parseVersionParts(left);
  const rightParts = parseVersionParts(right);
  for (let index = 0; index < 2; index++) {
    const diff = leftParts[index] - rightParts[index];
    if (diff !== 0) {
      return diff;
    }
  }
  const leftPatch = String(leftParts[2]);
  const rightPatch = String(rightParts[2]);
  const length = Math.max(leftPatch.length, rightPatch.length);
  for (let index = 0; index < length; index++) {
    const diff = Number(leftPatch[index] ?? "0") - Number(rightPatch[index] ?? "0");
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function parseVersionParts(value: string): [number, number, number] {
  const trimmed = (value ?? "").trim();
  const parts = trimmed.split(".").map((p) => Number.parseInt(p, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

export function normalizeVersion(value: string): string {
  const [major, minor, patch] = parseVersionParts(value);
  return `${major}.${minor}.${patch}`;
}