const STORE_PREFIX = "/publishkit";

/** 将商店模块沿用的业务路径映射到 Plus 统一发布接口 */
export function mapStorePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error("请求路径不能为空");
  }
  if (/^https?:\/\//i.test(trimmed)) {
    throw new Error("禁止向绝对 URL 发送带令牌的商店请求");
  }
  const qIndex = trimmed.indexOf("?");
  const rawPath = qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed;
  const query = qIndex >= 0 ? trimmed.slice(qIndex) : "";
  const source = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;

  let mapped: string | undefined;
  if (source === "/dev/auth/me") mapped = "/developer";
  else if (source === "/dev/auth/me/display-name") mapped = "/developer/display-name";
  else if (source === "/dev/auth/me/bundle-id-prefix") mapped = "/developer/bundle-id-prefix";
  else if (source === "/dev/agent-os-versions") mapped = "/agent-os-versions";
  else if (source === "/categories") mapped = "/categories";
  else if (source === "/dev/apps") mapped = "/apps";
  else if (source === "/dev/apps/platform-versions/review-status") mapped = "/apps/review-status";
  else {
    const appMatch = source.match(/^\/dev\/apps\/([^/]+)(\/.*)?$/);
    if (appMatch) {
      const appId = appMatch[1];
      const rest = appMatch[2] ?? "";
      if (rest === "") mapped = `/apps/${appId}`;
      else if (rest === "/platform-versions") mapped = `/apps/${appId}/platform-versions`;
      else if (rest === "/cancel-review") mapped = `/apps/${appId}/cancel-review`;
      else if (rest === "/installers/validate") mapped = `/apps/${appId}/installers/validate`;
      else if (rest === "/platforms/WEB/oauth-secret") mapped = `/apps/${appId}/web-oauth/secret`;
      else if (rest === "/platforms/WEB/callback") mapped = `/apps/${appId}/web-oauth/callback`;
      else if (rest === "/platforms/WEB/oauth-secret/reset") mapped = `/apps/${appId}/web-oauth/secret/reset`;
      else {
        const platformCancel = rest.match(/^\/platforms\/([^/]+)\/cancel-review$/);
        if (platformCancel) {
          mapped = `/apps/${appId}/platforms/${platformCancel[1]}/cancel-review`;
        }
      }
    } else if (source === "/dev/files/upload-session" || source.startsWith("/dev/files/")) {
      mapped = source.replace(/^\/dev\/files/, "/files");
    }
  }

  if (!mapped) {
    throw new Error(`未映射的商店路径: ${source}`);
  }
  return `${STORE_PREFIX}${mapped}${query}`;
}

export function publishStoreUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${mapStorePath(path)}`;
}
