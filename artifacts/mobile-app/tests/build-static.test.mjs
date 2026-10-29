import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";

test("static build uses an isolated Metro for both platforms and preserves output layout", { timeout: 20000 }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mobile-static-build-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, "app");
  const scripts = path.join(project, "scripts");
  await fs.mkdir(scripts, { recursive: true });
  await fs.mkdir(path.join(root, "bin"));
  await fs.mkdir(path.join(project, "assets"));
  await fs.writeFile(path.join(root, "pnpm-workspace.yaml"), "packages: [app]\n");
  await fs.writeFile(path.join(project, "assets", "icon.png"), "test image");
  for (const name of ["build.js", "build-metro.js"]) {
    await fs.copyFile(new URL(`../scripts/${name}`, import.meta.url), path.join(scripts, name));
  }
  // Replace only the external Expo executable. Run the real build script,
  // HTTP downloads, asset processing, manifest rewriting and process cleanup.
  await fs.writeFile(path.join(root, "bin", "pnpm"), `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]);
assert.ok(port > 0);
assert.equal(process.env.PORT, String(port));
assert.equal(process.env.CI, "1");
assert.ok(args.includes("--no-dev") && args.includes("--minify"));
assert.equal(process.env.EXPO_PACKAGER_PROXY_URL, undefined);
assert.equal(process.env.REACT_NATIVE_PACKAGER_HOSTNAME, undefined);
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:" + port);
  fs.appendFileSync("requests.jsonl", JSON.stringify({port, path:url.pathname, query:Object.fromEntries(url.searchParams)}) + "\\n");
  if (url.pathname === "/status") return res.end("packager-status:running");
  if (url.pathname.endsWith(".bundle")) {
    res.setHeader("content-type", "application/javascript");
    return res.end('var asset={httpServerLocation:"/assets/?unstable_path=assets",hash:"icon-hash",name:"icon",type:"png"};');
  }
  if (url.pathname === "/manifest") {
    assert.ok(["ios","android"].includes(req.headers["expo-platform"]));
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({
      launchAsset:{url:"http://127.0.0.1:" + port + "/entry.bundle"},
      assets:[{hash:"icon-hash",url:"http://127.0.0.1:" + port + "/icon.png"}],
      extra:{expoClient:{},expoGo:{packagerOpts:{dev:true}}}
    }));
  }
  res.writeHead(404).end();
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => {
  fs.writeFileSync("metro-stopped", "yes");
  server.close(() => process.exit(0));
});
`, { mode: 0o755 });
  const child = spawn(process.execPath, [path.join(scripts, "build.js")], {
    cwd: project,
    env: {
      ...process.env,
      PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
      REPLIT_INTERNAL_APP_DOMAIN: "build.example",
      BASE_PATH: "/mobile-app/",
      PORT: "9000",
      EXPO_PACKAGER_PROXY_URL: "https://preview.example",
      REACT_NATIVE_PACKAGER_HOSTNAME: "preview.example",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let logs = "";
  child.stdout.on("data", (data) => { logs += data; });
  child.stderr.on("data", (data) => { logs += data; });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, logs);
  const requests = (await fs.readFile(path.join(project, "requests.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(new Set(requests.map((req) => req.port)).size, 1);
  assert.ok(requests.some((req) => req.path === "/status"));
  assert.equal(requests.filter((req) => req.path === "/manifest").length, 2);
  const bundles = requests.filter((req) => req.path.endsWith(".bundle"));
  assert.deepEqual(bundles.map((req) => req.query.platform), ["ios", "android"]);
  for (const { query } of bundles) {
    assert.equal(query.dev, "false");
    assert.equal(query.minify, "true");
    assert.equal(query.hot, "false");
    assert.equal(query.lazy, "false");
  }
  const output = path.join(project, "static-build");
  const timestamp = (await fs.readdir(output)).find((name) => /^\d+-\d+$/.test(name));
  assert.ok(timestamp);
  for (const platform of ["ios", "android"]) {
    const manifest = JSON.parse(await fs.readFile(path.join(output, platform, "manifest.json")));
    assert.equal(manifest.launchAsset.url, `https://build.example/mobile-app/${timestamp}/_expo/static/js/${platform}/bundle.js`);
    assert.equal(manifest.extra.expoGo.packagerOpts.dev, false);
    assert.equal(manifest.assets[0].url, `https://build.example/mobile-app/${timestamp}/_expo/static/js/assets/icon.png`);
    const bundle = await fs.readFile(path.join(output, timestamp, "_expo/static/js", platform, "bundle.js"), "utf8");
    assert.ok(bundle.includes(`httpServerLocation:"https://build.example/mobile-app/${timestamp}/_expo/static/js/assets"`));
  }
  assert.equal(await fs.readFile(path.join(output, timestamp, "_expo/static/js/assets/icon.png"), "utf8"), "test image");
  // The owned subprocess must receive cleanup; don't confuse parent exit
  // with actually stopping the bundler.
  for (let i = 0; i < 50; i++) {
    if (await fs.stat(path.join(project, "metro-stopped")).catch(() => null)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(await fs.readFile(path.join(project, "metro-stopped"), "utf8"), "yes");
});
