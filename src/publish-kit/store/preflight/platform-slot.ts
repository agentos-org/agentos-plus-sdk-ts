/** 预审平台标识 → 商店安装包槽位（用于架构 / zip 主程序文案） */
export function resolvePlatformSlot(platform: string, linuxSlot?: "arm64" | "x64"): string | undefined {
  const p = platform.trim().toUpperCase();
  if (p === "MAC" || p === "MACOS") {
    return "MAC_ARM64";
  }
  if (p === "WINDOWS" || p === "WIN") {
    return "WINDOWS_X64";
  }
  if (p === "LINUX" || p === "AGENTOS") {
    if (linuxSlot === "arm64") {
      return "LINUX_ARM64";
    }
    if (linuxSlot === "x64") {
      return "LINUX_X64";
    }
  }
  return undefined;
}