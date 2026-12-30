import { readFile } from "node:fs/promises";

/** 轻量解析 agentstore.yaml（首版子集，无额外依赖） */
export type AgentStoreYaml = {
  appName?: string;
  bundleIdSuffix?: string;
  category?: string;
  supportedLanguages?: string;
  descriptions?: { en?: string; zh?: string };
  icon?: string;
  screenshots?: string[];
  platforms?: Record<
    string,
    {
      version?: string;
      releaseNotes?: string;
      minSupportedOsVersion?: string;
      artifactPath?: string;
    }
  >;
};

export async function loadAgentStoreYaml(path: string): Promise<AgentStoreYaml> {
  const text = await readFile(path, "utf8");
  const lines = text.split("\n");
  const root: AgentStoreYaml = { platforms: {}, descriptions: {}, screenshots: [] };
  let section: string | null = null;
  let platformKey: string | null = null;

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) {
      continue;
    }
    const indent = line.match(/^\s*/)?.[0].length ?? 0;

    if (indent === 0 && line.endsWith(":")) {
      section = line.slice(0, -1).trim();
      platformKey = null;
      continue;
    }

    const kv = line.trim().match(/^([\w-]+):\s*(.*)$/);
    if (!kv) {
      continue;
    }
    const key = kv[1];
    let value = kv[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (section === "platforms" && indent >= 2) {
      if (indent === 2 && line.trim().endsWith(":")) {
        platformKey = key;
        root.platforms![platformKey] = root.platforms![platformKey] ?? {};
        continue;
      }
      if (platformKey && indent >= 4) {
        const plat = root.platforms![platformKey];
        if (key === "version") plat.version = value;
        if (key === "releaseNotes") plat.releaseNotes = value;
        if (key === "minSupportedOsVersion") plat.minSupportedOsVersion = value;
        if (key === "artifactPath") plat.artifactPath = value;
      }
      continue;
    }

    if (section === "descriptions" && key === "en") root.descriptions!.en = value;
    if (section === "descriptions" && key === "zh") root.descriptions!.zh = value;
    if (section === null || indent === 0) {
      if (key === "appName") root.appName = value;
      if (key === "bundleIdSuffix") root.bundleIdSuffix = value;
      if (key === "category") root.category = value;
      if (key === "supportedLanguages") root.supportedLanguages = value;
      if (key === "icon") root.icon = value;
    }
    if (key === "screenshots" && value.startsWith("-")) {
      root.screenshots!.push(value.replace(/^-\s*/, ""));
    }
  }

  return root;
}