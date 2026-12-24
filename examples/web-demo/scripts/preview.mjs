#!/usr/bin/env node
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const siteRoot = join(pkgRoot, "site");
const port = Number(process.env.PORT ?? "4173");

const mime = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};

function resolvePath(urlPath) {
  const rel = normalize(decodeURIComponent(urlPath === "/" ? "/index.html" : urlPath)).replace(/^(\.\.(\/|\\|$))+/, "");
  const file = join(siteRoot, rel);
  if (!file.startsWith(siteRoot)) {
    return null;
  }
  return file;
}

const server = createServer(async (req, res) => {
  try {
    const file = resolvePath(new URL(req.url ?? "/", `http://${req.headers.host}`).pathname);
    if (!file || !existsSync(file)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": mime[extname(file).toLowerCase()] ?? "application/octet-stream" });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(String(err));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`静态示例已启动: http://127.0.0.1:${port}/ （目录 ${siteRoot}）`);
});