#!/usr/bin/env node
/**
 * 生成 MAC / Windows / AgentOS 联调用示例产物（本地预检结构合法，服务端校验仍取决于规则）。
 */
import { mkdir, writeFile, chmod, copyFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = join(root, "fixtures");
const artifacts = join(fixtures, "artifacts");

async function writeExecutable(path, body) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body, "utf8");
  await chmod(path, 0o755);
}

async function zipDir(cwd, zipPath, entries) {
  await mkdir(dirname(zipPath), { recursive: true });
  const args = ["-qr", zipPath, ...entries];
  await execFileAsync("zip", args, { cwd });
}

async function main() {
  const macApp = join(fixtures, "macos", "DemoApp.app");
  const macExec = join(macApp, "Contents", "MacOS", "Demo");
  await writeExecutable(
    macExec,
    `#!/bin/sh
echo "Agent Store SDK demo macOS binary"
`,
  );
  await writeFile(
    join(macApp, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleName</key><string>DemoApp</string></dict></plist>`,
    "utf8",
  );

  const winExe = join(fixtures, "windows", "Demo.exe");
  await mkdir(dirname(winExe), { recursive: true });
  await writeFile(winExe, Buffer.from("MZ demo\r\n"));

  const agtPayload = join(fixtures, "agentos-payload");
  await writeExecutable(
    join(agtPayload, "bin", "demo"),
    `#!/bin/sh
echo "Agent Store SDK demo AgentOS payload"
`,
  );
  await writeFile(
    join(agtPayload, "index.html"),
    "<!DOCTYPE html><html><body><h1>SDK Demo</h1></body></html>",
    "utf8",
  );

  await mkdir(artifacts, { recursive: true });
  await zipDir(join(fixtures, "macos"), join(artifacts, "macos-demo.zip"), ["DemoApp.app"]);
  await zipDir(join(fixtures, "windows"), join(artifacts, "windows-demo.zip"), ["Demo.exe"]);

  console.log("fixtures 已生成:");
  console.log("  ", join(fixtures, "macos", "DemoApp.app"));
  console.log("  ", join(artifacts, "macos-demo.zip"));
  console.log("  ", join(artifacts, "windows-demo.zip"));
  console.log("  ", agtPayload);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});