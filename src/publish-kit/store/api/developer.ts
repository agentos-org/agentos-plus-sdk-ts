import type { HttpClient } from "../http/client.js";
import type { DeveloperMe } from "../http/types.js";
import { AgentStoreError } from "../errors/index.js";

export function isDeveloperProfileComplete(me: DeveloperMe): boolean {
  return Boolean(me.displayName?.trim() && me.bundleIdPrefix?.trim());
}

export class DeveloperApi {
  constructor(private readonly http: HttpClient) {}

  async getMe(): Promise<DeveloperMe> {
    return this.http.fetchApi<DeveloperMe>("/dev/auth/me");
  }

  async setDisplayName(displayName: string): Promise<DeveloperMe> {
    return this.http.fetchApi<DeveloperMe>("/dev/auth/me/display-name", {
      method: "PATCH",
      body: { displayName },
    });
  }

  async setBundleIdPrefix(bundleIdPrefix: string): Promise<DeveloperMe> {
    return this.http.fetchApi<DeveloperMe>("/dev/auth/me/bundle-id-prefix", {
      method: "PATCH",
      body: { bundleIdPrefix },
    });
  }

  async assertProfileComplete(): Promise<DeveloperMe> {
    const me = await this.getMe();
    if (isDeveloperProfileComplete(me)) {
      return me;
    }
    throw new AgentStoreError(
      "开发者资料不完整，请先设置显示名称和 Bundle ID 前缀",
      "profile_incomplete",
      "DEVELOPER_PROFILE_INCOMPLETE",
    );
  }

  async listAgentOsVersions(platform: string): Promise<Array<{ version: string; label?: string }>> {
    const query = new URLSearchParams({ platform }).toString();
    return this.http.fetchApi<Array<{ version: string; label?: string }>>(`/dev/agent-os-versions?${query}`);
  }
}
