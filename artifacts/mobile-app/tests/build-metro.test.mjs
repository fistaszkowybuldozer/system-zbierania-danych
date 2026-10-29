import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import metro from "../scripts/build-metro.js";

async function serve(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("build port is available and distinct from running preview servers", async (t) => {
  const canvas = await serve(t, (_req, res) => res.end("<html>Canvas</html>"));
  const expo = await serve(t, (_req, res) => res.end("packager-status:running"));
  const port = await metro.findAvailablePort();
  assert.notEqual(port, Number(new URL(canvas).port));
  assert.notEqual(port, Number(new URL(expo).port));
  const server = http.createServer();
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  await new Promise((resolve) => server.close(resolve));
  assert.equal((await fetch(canvas)).status, 200);
  assert.equal(await metro.checkMetroHealth(expo), true);
});

test("HTTP 200 from Canvas or other content is not Metro", async (t) => {
  for (const body of ["<html>Canvas</html>", '{"status":"ok"}', "not packager-status:running"]) {
    const url = await serve(t, (_req, res) => res.end(body));
    assert.equal(await metro.checkMetroHealth(url), false);
  }
});

test("Metro health requires its exact status body and a successful response", async (t) => {
  const url = await serve(t, (req, res) => {
    assert.equal(req.url, "/status");
    res.end("packager-status:running\n");
  });
  assert.equal(await metro.checkMetroHealth(url), true);
  const failure = await serve(t, (_req, res) => {
    res.writeHead(503);
    res.end("packager-status:running");
  });
  assert.equal(await metro.checkMetroHealth(failure), false);
  const redirect = await serve(t, (_req, res) => {
    res.writeHead(302, { Location: url });
    res.end();
  });
  assert.equal(await metro.checkMetroHealth(redirect), false);
});

test("unreachable Metro fails its health check", async () => {
  const port = await metro.findAvailablePort();
  assert.equal(await metro.checkMetroHealth(`http://127.0.0.1:${port}`), false);
});

test("build uses its own port and does not inherit preview URL overrides", () => {
  const env = {
    PORT: "9000",
    EXPO_PACKAGER_PROXY_URL: "https://preview.example",
    REACT_NATIVE_PACKAGER_HOSTNAME: "preview.example",
    RCT_METRO_PORT: "8081",
    EXPO_PUBLIC_DOMAIN: "deployment.example",
  };
  const result = metro.createMetroEnvironment(env, 45678);
  assert.equal(result.PORT, "45678");
  assert.equal(result.CI, "1"); // Port races fail instead of prompting/reusing a server.
  assert.equal(result.EXPO_PUBLIC_DOMAIN, env.EXPO_PUBLIC_DOMAIN);
  for (const key of ["EXPO_PACKAGER_PROXY_URL", "REACT_NATIVE_PACKAGER_HOSTNAME", "RCT_METRO_PORT"]) {
    assert.equal(result[key], undefined);
    assert.ok(env[key], "original preview environment remains untouched");
  }
});
