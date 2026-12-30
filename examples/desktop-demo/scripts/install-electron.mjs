#!/usr/bin/env node
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = join(pkgRoot, "..", "..");
const electronPkg = join(pkgRoot, "node_modules", "electron");
const pathTxt = join(electronPkg, "path.txt");

const DEFAULT_ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/";

function loadDotEnv(filePath) {
  if (!existsSync(filePath)) {
    return {};
  }
  const vars = {};
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

function resolveElectronMirror() {
  const fromEnv = process.env.ELECTRON_MIRROR?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const dotEnv = loadDotEnv(join(pkgRoot, ".env"));
  const fromDotEnv = dotEnv.ELECTRON_MIRROR?.trim();
  if (fromDotEnv) {
    return fromDotEnv;
  }
  return DEFAULT_ELECTRON_MIRROR;
}

function electronReady() {
  if (!existsSync(pathTxt)) {
    return false;
  }
  const name = readFileSync(pathTxt, "utf8").trim();
  return Boolean(name && existsSync(join(electronPkg, "dist", name)));
}

if (electronReady()) {
  console.log("Electron 二进制已就绪，跳过下载");
  process.exit(0);
}

if (!existsSync(join(electronPkg, "install.js"))) {
  console.error("未找到 electron 包，请先执行: pnpm install");
  process.exit(1);
}

const tmpDir = join(workspaceRoot, ".electron-tmp");
mkdirSync(tmpDir, { recursive: true });

const electronMirror = resolveElectronMirror();
console.log(
  `正在下载 Electron 二进制（镜像: ${electronMirror}，可改 .env 的 ELECTRON_MIRROR 或 export）…`,
);
execSync("node install.js", {
  cwd: electronPkg,
  stdio: "inherit",
  env: {
    ...process.env,
    TMPDIR: tmpDir,
    ELECTRON_MIRROR: electronMirror,
  },
});

if (!electronReady()) {
  console.error("Electron 安装未完成，请检查网络后重试: pnpm run electron:install");
  process.exit(1);
}

console.log("Electron 安装完成");