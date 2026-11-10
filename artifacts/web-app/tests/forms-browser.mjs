import { createRequire } from "node:module";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(path.join(root, "artifacts/api-server/package.json"));
const { build } = require("esbuild");
const directory = await mkdtemp(path.join(tmpdir(), "form-controls-browser-"));
let server;
try {
  const bundle = await build({
    entryPoints: [path.join(root, "artifacts/web-app/tests/forms-browser.tsx")],
    bundle: true, write: false, platform: "browser", format: "iife",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
    tsconfig: path.join(root, "artifacts/web-app/tsconfig.json"),
    alias: { "@": path.join(root, "artifacts/web-app/src") },
  });
  server = http.createServer((req, res) => {
    if (req.url === "/bundle.js") { res.setHeader("Content-Type", "application/javascript"); res.end(bundle.outputFiles[0].text); }
    else { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><div id="root"></div><script src="/bundle.js"></script>'); }
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  const chromeDir = (await readdir("/nix/store")).find((name) => name.includes("playwright-chromium"));
  const chrome = process.env.CHROMIUM_PATH ?? (chromeDir ? `/nix/store/${chromeDir}/chrome-linux/chrome` : "chromium");
  const child = spawn(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    `--user-data-dir=${directory}`, "--virtual-time-budget=7000", "--dump-dom", `http://127.0.0.1:${address.port}/`], { stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; let errors = "";
  child.stdout.on("data", (data) => { output += data; });
  child.stderr.on("data", (data) => { errors += data; });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30000);
  const [code] = await once(child, "exit"); clearTimeout(timeout);
  assert.equal(code, 0, errors.slice(-1500));
  const result = output.match(/<pre id="test-result">([^<]+)/)?.[1];
  assert.equal(result, "PASS", result ?? output.slice(-2000));
  console.log("PASS Chromium form controls, structured rich text, validation, dates and append-only record/case templates");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
