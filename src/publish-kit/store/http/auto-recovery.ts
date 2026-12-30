import type { DeveloperMe } from "./types.js";

export function isDeveloperProfileComplete(me: DeveloperMe): boolean {
  return Boolean(me.displayName?.trim() && me.bundleIdPrefix?.trim());
}
