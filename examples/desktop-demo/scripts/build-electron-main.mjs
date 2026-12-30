import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

await esbuild.build({
  entryPoints: [join(root, "electron", "main.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: join(root, "electron", "dist", "main.cjs"),
  // SDK 为纯 ESM 且 exports 无 require；打进 main.cjs，避免 Electron 运行时 require 失败
  // @napi-rs/keyring 含平台 .node 二进制，不可 bundle，运行时从 node_modules 加载
  external: [
    "electron",
    "@napi-rs/keyring",
    "@napi-rs/keyring-darwin-arm64",
    "@napi-rs/keyring-darwin-x64",
    "@napi-rs/keyring-linux-arm64-gnu",
    "@napi-rs/keyring-linux-arm64-musl",
    "@napi-rs/keyring-linux-x64-gnu",
    "@napi-rs/keyring-linux-x64-musl",
    "@napi-rs/keyring-win32-arm64-msvc",
    "@napi-rs/keyring-win32-ia32-msvc",
    "@napi-rs/keyring-win32-x64-msvc",
  ],
  sourcemap: true,
  logLevel: "info",
});

console.log("electron/dist/main.cjs 已生成");