import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";
import { access, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(here, "../..");
const apiDir = path.resolve(mobileDir, "../api-server");
const requireApi = createRequire(path.join(apiDir, "package.json"));
const { build } = requireApi("esbuild");
const chromiumBinary = await resolveChromiumBinary();
const fixtureAuth = "task29-browser-fixture-only";
const temporaryDirectory = await mkdtemp(
  path.join(os.tmpdir(), "task29-chromium-"),
);
const bundlePath = path.join(temporaryDirectory, "browser-bundle.js");
const imagePath = path.join(temporaryDirectory, "selected-original.png");
const expectedImageBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=",
  "base64",
);
await writeFile(imagePath, expectedImageBytes);

const state = {
  tagRequests: 0,
  ocrRequests: [],
  saveRequests: [],
  listRequests: 0,
  records: [],
  idempotentRecords: new Map(),
};

let server;
let chromium;
let cdp;
let temporaryProfile;

async function resolveChromiumBinary() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  // Replit's PATH wrapper may report a version but fail to expose CDP in
  // headless test runs. Prefer the full Playwright browser in the Nix store.
  try {
    const installed = await readdir("/nix/store");
    const candidates = installed
      .filter((entry) => entry.includes("playwright-chromium"))
      .sort()
      .map((entry) => path.join("/nix/store", entry, "chrome-linux", "chrome"));
    for (const candidate of candidates) {
      try { await access(candidate); return candidate; } catch {}
    }
  } catch {}
  return "chromium";
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function parseImagePart(body, contentType) {
  const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.slice(1).find(Boolean);
  assert.ok(boundary, "OCR request includes a multipart boundary");
  const fieldStart = body.indexOf(Buffer.from('name="image"'));
  assert.notEqual(fieldStart, -1, "multipart request contains the image field");
  const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), fieldStart);
  assert.notEqual(headerEnd, -1, "multipart image part has headers");
  const partStart = headerEnd + 4;
  const partEnd = body.indexOf(Buffer.from(`\r\n--${boundary}`), partStart);
  assert.notEqual(partEnd, -1, "multipart image part has a closing boundary");
  const headers = body.subarray(fieldStart, headerEnd).toString("latin1");
  let imageBytes = body.subarray(partStart, partEnd);
  if (imageBytes.length >= 2 && imageBytes.subarray(-2).equals(Buffer.from("\r\n"))) {
    imageBytes = imageBytes.subarray(0, -2);
  }
  const filename = headers.match(/filename="([^"]*)"/)?.[1] ?? "";
  const mimeType = headers.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim() ?? "";
  return {
    filename,
    mimeType,
    bytes: imageBytes,
  };
}

function isAuthorized(request) {
  return request.headers.authorization === `Bearer ${fixtureAuth}`;
}

async function apiRequest(request, response, url) {
  if (!isAuthorized(request)) {
    sendJson(response, 401, { error: "Fixture authentication required." });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/tags") {
    state.tagRequests += 1;
    if (state.tagRequests === 1) {
      sendJson(response, 503, { error: "Temporary fixture tag outage." });
      return;
    }
    sendJson(response, 200, [
      { id: 7, name: "Faktura", color: "#2b6cb0", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: 8, name: "Umowa", color: "#2f855a", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/ocr/jobs") {
    sendJson(response, 200, []);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/ocr") {
    const body = await readBody(request);
    const image = parseImagePart(body, request.headers["content-type"] ?? "");
    state.ocrRequests.push(image);
    sendJson(response, 202, {
      id: "22222222-2222-4222-8222-222222222222",
      status: "pending",
      attemptCount: 0,
      maxAttempts: 3,
      attachmentId: "11111111-1111-4111-8111-111111111111",
      errorMessage: null,
      createdAt: "2026-10-18T00:00:00.000Z",
      updatedAt: "2026-10-18T00:00:00.000Z",
    });
    return;
  }

  if (
    request.method === "GET" &&
    url.pathname === "/api/ocr/jobs/22222222-2222-4222-8222-222222222222"
  ) {
    sendJson(response, 200, {
      id: "22222222-2222-4222-8222-222222222222",
      status: "completed",
      attemptCount: 1,
      maxAttempts: 3,
      attachmentId: "11111111-1111-4111-8111-111111111111",
      errorMessage: null,
      createdAt: "2026-10-18T00:00:00.000Z",
      updatedAt: "2026-10-18T00:00:01.000Z",
      result: {
        title: "OCR invoice draft",
        content: "Recognized invoice total: 42.00",
        suggestedTags: ["Faktura", "Unknown suggestion"],
      },
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/records") {
    const body = JSON.parse((await readBody(request)).toString("utf8"));
    const idempotencyKey = request.headers["idempotency-key"];
    state.saveRequests.push({ body, idempotencyKey });
    const existing = state.idempotentRecords.get(idempotencyKey);
    if (existing) {
      sendJson(response, 201, existing);
      return;
    }

    const tags = [
      { id: 7, name: "Faktura", color: "#2b6cb0" },
      { id: 8, name: "Umowa", color: "#2f855a" },
    ].filter((tag) => body.tagIds?.includes(tag.id));
    const saved = {
      id: state.records.length + 1,
      title: body.title,
      content: body.content ?? "",
      source: body.source ?? "web_form",
      createdBy: "task29-browser-fixture",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tags,
    };
    state.idempotentRecords.set(idempotencyKey, saved);
    state.records.push(saved);
    // Hold the response briefly so a second UI press races the same in-flight save.
    await new Promise((resolve) => setTimeout(resolve, 300));
    sendJson(response, 201, saved);
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/records") {
    state.listRequests += 1;
    sendJson(response, 200, {
      records: [...state.records].reverse(),
      total: state.records.length,
    });
    return;
  }

  sendJson(response, 404, { error: "Unknown browser-fixture API route." });
}

async function startServer(bundle) {
  server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Task 29 Chromium browser-flow fixture</title>
    <style>
      html, body, #root { margin: 0; min-height: 100%; }
      body { font: 15px/1.45 system-ui, sans-serif; background: #f7f8fa; }
      .browser-harness { min-height: 100vh; }
      .gallery-picker { display: block; padding: 12px; background: #fff; }
      [data-testid="task29-tag-error"] { display: flex; gap: 12px; padding: 10px; background: #fff0f0; }
      [data-testid="task29-record-list"] { padding: 20px; }
    </style>
  </head>
  <body><div id="root"></div><script src="/browser-bundle.js"></script></body>
</html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/browser-bundle.js") {
        response.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(bundle);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        await apiRequest(request, response, url);
        return;
      }
      response.writeHead(404).end("Not found");
    } catch (error) {
      if (!response.headersSent) {
        sendJson(response, 500, {
          error: error instanceof Error ? error.message : String(error),
        });
      } else {
        response.destroy(error instanceof Error ? error : undefined);
      }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

async function reservePort() {
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function startChromium() {
  const port = await reservePort();
  temporaryProfile = path.join(temporaryDirectory, "chromium-profile");
  chromium = spawn(
    chromiumBinary,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-zygote",
      "--hide-scrollbars",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${temporaryProfile}`,
      "about:blank",
    ],
    { detached: true, stdio: "ignore" },
  );

  let version;
  const deadline = Date.now() + 15000;
  while (!version && Date.now() < deadline) {
    if (chromium.exitCode !== null) {
      throw new Error(`Chromium exited early with code ${chromium.exitCode}.`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) version = await response.json();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.ok(version?.webSocketDebuggerUrl, "Chromium exposes its DevTools socket");
  const targetsResponse = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = await targetsResponse.json();
  const pageTarget = targets.find((target) => target.type === "page");
  assert.ok(pageTarget?.webSocketDebuggerUrl, "Chromium page target is available");
  cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("DOM.enable");
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    this.browserErrors = [];
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") {
        this.browserErrors.push(
          message.params.exceptionDetails.exception?.description ??
            message.params.exceptionDetails.text,
        );
      }
      if (
        message.method === "Runtime.consoleAPICalled" &&
        message.params.type === "error"
      ) {
        this.browserErrors.push(
          message.params.args.map((argument) => argument.value).join(" "),
        );
      }
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message));
      } else {
        pending.resolve(message.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    }
    return result.result.value;
  }
}

async function waitFor(description, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await predicate();
    if (lastValue) return lastValue;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `Timed out waiting for ${description}.${cdp.browserErrors.length ? ` Browser errors: ${cdp.browserErrors.join(" | ")}` : ""}`,
  );
}

async function click(testId) {
  const clicked = await cdp.evaluate(`(() => {
    const element = document.querySelector('[data-testid="${testId}"]');
    if (!element) return false;
    element.click();
    return true;
  })()`);
  assert.equal(clicked, true, `Expected ${testId} to be present and clickable.`);
}

async function setInputValue(testId, value) {
  const result = await cdp.evaluate(`(() => {
    const element = document.querySelector('[data-testid="${testId}"]');
    if (!element) return "missing";
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return element.value;
  })()`);
  assert.equal(result, value, `${testId} accepts edited browser input.`);
}

async function stopChromium() {
  if (cdp?.socket?.readyState === WebSocket.OPEN) {
    cdp.socket.close();
  }
  if (!chromium) return;
  const signalProcessGroup = (signal) => {
    try {
      process.kill(-chromium.pid, signal);
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
    }
  };
  signalProcessGroup("SIGTERM");
  if (chromium.exitCode === null) {
    const stopped = await Promise.race([
      once(chromium, "exit").then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);
    if (!stopped) signalProcessGroup("SIGKILL");
    if (chromium.exitCode === null) await once(chromium, "exit");
  }
  // Chrome can leave renderers behind after its main process has exited.
  signalProcessGroup("SIGKILL");
}

async function removeTemporaryDirectory() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(temporaryDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt >= 5 || !["ENOTEMPTY", "EBUSY", "EPERM"].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

try {
  await build({
    entryPoints: [path.join(here, "entry.tsx")],
    outfile: bundlePath,
    absWorkingDir: mobileDir,
    bundle: true,
    platform: "browser",
    format: "iife",
    target: ["chrome120"],
    define: {
      __DEV__: "false",
      process: '{"env":{"NODE_ENV":"production"}}',
      "process.env.NODE_ENV": '"production"',
    },
    jsx: "automatic",
    resolveExtensions: [
      ".web.tsx",
      ".web.ts",
      ".web.jsx",
      ".web.js",
      ".tsx",
      ".ts",
      ".jsx",
      ".js",
      ".json",
    ],
    minify: true,
    sourcemap: false,
    logLevel: "warning",
    loader: {
      ".js": "jsx",
      ".ttf": "dataurl",
      ".woff": "dataurl",
      ".woff2": "dataurl",
    },
    alias: {
      "@": mobileDir,
      "@/lib/OfflineRecordsProvider": path.join(here, "OfflineProvider.tsx"),
      "@/lib/WorkspaceProvider": path.join(here, "WorkspaceScope.tsx"),
      "react-native": "react-native-web",
    },
    plugins: [
      {
        name: "task29-browser-native-boundaries",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /(?:^|\/)WorkspaceProvider$/ }, () => ({
            path: path.join(here, "WorkspaceScope.tsx"),
          }));
          pluginBuild.onResolve({ filter: /^expo-crypto$/ }, () => ({
            path: "expo-crypto",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^expo-crypto$/, namespace: "task29" },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `export const randomUUID = () => crypto.randomUUID();`,
            }),
          );
          pluginBuild.onResolve({ filter: /^@clerk\/expo$/ }, () => ({
            path: "@clerk/expo",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^@clerk\/expo$/, namespace: "task29" },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `export const useAuth = () => ({ userId: "task29-browser-fixture" });`,
            }),
          );
          pluginBuild.onResolve({ filter: /^expo-image-picker$/ }, () => ({
            path: "expo-image-picker",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^expo-image-picker$/, namespace: "task29" },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `export const requestMediaLibraryPermissionsAsync = async () => ({ granted: true });
export const requestCameraPermissionsAsync = async () => ({ granted: true });
export const launchImageLibraryAsync = async () => window.__TASK29_PICK_IMAGE();
export const launchCameraAsync = async () => { throw new Error("Camera selection is a native-only boundary in this browser test."); };`,
            }),
          );
          pluginBuild.onResolve({ filter: /^expo-haptics$/ }, () => ({
            path: "expo-haptics",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^expo-haptics$/, namespace: "task29" },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `export const ImpactFeedbackStyle = { Light: "light" };
export const NotificationFeedbackType = { Success: "success", Error: "error" };
export const impactAsync = async () => {};
export const notificationAsync = async () => {};`,
            }),
          );
          pluginBuild.onResolve({ filter: /^expo-image$/ }, () => ({
            path: "expo-image",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^expo-image$/, namespace: "task29" },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `export { Image } from "react-native";`,
            }),
          );
          pluginBuild.onResolve({ filter: /^expo-router$/ }, () => ({
            path: "expo-router",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^expo-router$/, namespace: "task29" },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `export const router = {
  push(destination) { window.__TASK29_NAVIGATE(destination.pathname, destination.params); },
  dismissAll() {},
  replace(destination) {
    const pathname = typeof destination === "string" ? destination : destination.pathname;
    window.__TASK29_NAVIGATE(pathname, typeof destination === "string" ? {} : destination.params);
  }
};
export const useLocalSearchParams = () => window.__TASK29_PARAMS || {};`,
            }),
          );
          pluginBuild.onResolve(
            { filter: /^react-native-safe-area-context$/ },
            () => ({
              path: "react-native-safe-area-context",
              namespace: "task29",
            }),
          );
          pluginBuild.onLoad(
            {
              filter: /^react-native-safe-area-context$/,
              namespace: "task29",
            },
            () => ({
              loader: "js",
              resolveDir: mobileDir,
              contents: `import React from "react";
export function SafeAreaProvider({ children }) { return React.createElement(React.Fragment, null, children); }
export function useSafeAreaInsets() { return { top: 0, right: 0, bottom: 0, left: 0 }; }`,
            }),
          );
          pluginBuild.onResolve({ filter: /^@\/components\/KeyboardAwareScrollViewCompat$/ }, () => ({
            path: "KeyboardAwareScrollViewCompat",
            namespace: "task29",
          }));
          pluginBuild.onLoad(
            { filter: /^KeyboardAwareScrollViewCompat$/, namespace: "task29" },
            () => ({
              loader: "tsx",
              resolveDir: mobileDir,
              contents: `import React from "react";
import { ScrollView } from "react-native";
export function KeyboardAwareScrollViewCompat({ children, ...props }) {
  return <ScrollView {...props}>{children}</ScrollView>;
}`,
            }),
          );
        },
      },
    ],
  });

  const bundle = await readFile(bundlePath, "utf8");
  const baseUrl = await startServer(bundle);
  await startChromium();
  await cdp.send("Page.navigate", { url: baseUrl });

  await waitFor(
    "the real scan screen to mount",
    () => cdp.evaluate('Boolean(document.querySelector("body")?.innerText.includes("Wybierz z galerii"))'),
  );
  await waitFor(
    "the initial list query and first failed tag request",
    () => state.listRequests >= 1 && state.tagRequests === 1,
  );
  await cdp.evaluate(`(() => {
    const galleryButton = [...document.querySelectorAll("*")].find(
      (element) => element.childElementCount === 0 && element.textContent.trim() === "Wybierz z galerii"
    );
    if (!galleryButton) throw new Error("Gallery selection button was not found.");
    galleryButton.click();
  })()`);
  await waitFor(
    "the real DOM file input exposed by the picker boundary",
    () => cdp.evaluate('Boolean(document.querySelector("[data-testid=task29-gallery-file-input]"))'),
  );
  const documentTree = await cdp.send("DOM.getDocument", { depth: -1 });
  const fileInput = await cdp.send("DOM.querySelector", {
    nodeId: documentTree.root.nodeId,
    selector: '[data-testid="task29-gallery-file-input"]',
  });
  assert.ok(fileInput.nodeId, "the gallery boundary renders an HTML file input");
  await cdp.send("DOM.setFileInputFiles", {
    nodeId: fileInput.nodeId,
    files: [imagePath],
  });
  await waitFor(
    "the selected original photo to render in the actual scan screen",
    () =>
      cdp.evaluate(
        'Boolean(document.querySelector("[data-testid=scan-analyze]") && document.querySelector("img")?.naturalWidth > 0)',
      ),
  );
  const originalPhotoUri = await cdp.evaluate('document.querySelector("img").currentSrc');

  await click("scan-analyze");
  await waitFor(
    "the actual generated OCR hook to POST the selected image",
    async () =>
      state.ocrRequests.length === 1 &&
      (await cdp.evaluate(
        'Boolean(document.querySelector("[data-testid=verify-title]"))',
      )),
    15000,
  );
  const uploadedImage = state.ocrRequests[0];
  assert.equal(uploadedImage.mimeType, "image/png");
  assert.equal(uploadedImage.bytes.compare(expectedImageBytes), 0);
  assert.ok(uploadedImage.filename, "multipart request names the uploaded image part");
  await waitFor(
    "the original image to remain rendered in VerifyScreen",
    () => cdp.evaluate(`(() => {
      const photo = document.querySelector('[data-testid="verify-photo"]');
      const renderedImage = photo?.querySelector("img");
      return Boolean(
        renderedImage &&
        renderedImage.naturalWidth > 0 &&
        renderedImage.currentSrc === ${JSON.stringify(originalPhotoUri)}
      );
    })()`),
  );
  await waitFor(
    "the real review screen tag-query error and retry control",
    () => cdp.evaluate('Boolean(document.querySelector("[data-testid=verify-tags-error]") && document.querySelector("[data-testid=verify-tags-retry]"))'),
  );
  await setInputValue("verify-title", "Verified invoice title");
  await setInputValue("verify-content", "Corrected amount: 42.00");
  await setInputValue("verify-location", "<b>Archiwum</b> file:///USB/folder");
  await click("verify-tags-retry");
  await waitFor(
    "the useListTags retry to recover through the production review control",
    async () => state.tagRequests === 2 &&
      await cdp.evaluate('!document.querySelector("[data-testid=verify-tags-error]")'),
  );
  assert.equal(await cdp.evaluate('document.querySelector("[data-testid=verify-title]").value'), "Verified invoice title");
  assert.equal(await cdp.evaluate('document.querySelector("[data-testid=verify-content]").value'), "Corrected amount: 42.00");
  assert.equal(await cdp.evaluate('document.querySelector("[data-testid=verify-photo] img")?.currentSrc || document.querySelector("img")?.currentSrc'), originalPhotoUri);
  await waitFor(
    "the OCR suggested tag to be preselected",
    () =>
      cdp.evaluate(
        '(() => { const chip = document.querySelector("[data-testid=tag-chip-7]"); return Boolean(chip && getComputedStyle(chip).borderWidth === "2px"); })()',
      ),
  );

  await setInputValue("verify-title", "Verified invoice title");
  await setInputValue("verify-content", "Corrected amount: 42.00");
  await setInputValue("verify-location", "<b>Archiwum</b> file:///USB/folder");
  await click("tag-chip-8");
  await waitFor(
    "the manually selected tag to be reflected in the real picker",
    () =>
      cdp.evaluate(
        '(() => { const chip = document.querySelector("[data-testid=tag-chip-8]"); return Boolean(chip && getComputedStyle(chip).borderWidth === "2px"); })()',
      ),
  );

  await cdp.evaluate(`(() => {
    const save = document.querySelector('[data-testid="verify-save"]');
    if (!save) throw new Error("Save control not found.");
    save.click();
    save.click();
  })()`);
  await waitFor(
    "the in-flight createRecord request",
    () => state.saveRequests.length === 1,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(state.saveRequests.length, 1, "a rapid duplicate save press is blocked");
  await waitFor(
    "save navigation to the list and query invalidation refetch",
    async () =>
      state.listRequests >= 2 &&
      (await cdp.evaluate(
        'Boolean(document.querySelector("[data-testid=task29-record-list]"))',
      )),
    15000,
  );
  await waitFor(
    "the saved record to be visible after the refetched list response",
    () => cdp.evaluate('document.querySelector("[data-testid=task29-record-list]")?.innerText.includes("Verified invoice title")'),
  );

  assert.equal(state.saveRequests.length, 1, "only one HTTP createRecord was sent");
  assert.deepEqual(state.saveRequests[0].body, {
    title: "Verified invoice title",
    content: "Corrected amount: 42.00",
    location: "<b>Archiwum</b> file:///USB/folder",
    source: "mobile",
    tagIds: [7, 8],
    attachmentId: "11111111-1111-4111-8111-111111111111",
  });
  assert.match(state.saveRequests[0].idempotencyKey, /^task29-browser-save-/);
  assert.equal(state.records.length, 1, "fixture contains one saved row");
  assert.equal(state.records[0].source, "mobile");
  assert.deepEqual(
    state.records[0].tags.map((tag) => tag.id),
    [7, 8],
  );

  console.log("PASS task29 Chromium scan → verify → save → list");
  console.log("  real Chromium/CDP and real DOM File → Blob → multipart OCR: passed");
  console.log("  actual useListTags 503 error → retry and actual list refetch: passed");
  console.log("  preserved original image, edited fields/tags, mobile source: passed");
  console.log("  duplicate save prevented; one shared createRecord HTTP request: passed");
} finally {
  await stopChromium();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  await removeTemporaryDirectory();
}