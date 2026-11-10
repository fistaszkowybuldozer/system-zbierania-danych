import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

// Boundary: the screen, shared generated OCR client, custom fetch, Blob/FormData,
// HTTP upload, response parsing, and route params are exercised for real. Only
// React rendering, Expo picker/haptics/router APIs, and native URI-to-file
// FormData adaptation are shims; native multipart is still sent to the fixture
// through Node's real FormData/fetch, while the browser path uses them directly.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const imageBytes = Buffer.from("authentic scan image bytes");

function compileModule(filename, dependencies = {}, globals = {}) {
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require(name) {
      assert.ok(name in dependencies, `Unexpected dependency ${name} in ${filename}`);
      return dependencies[name];
    },
    ...globals,
  }, { filename });
  return module.exports;
}

async function createFixture() {
  const calls = [];
  const callWaiters = [];
  let respond = async () => ({
    status: 202,
    body: {
      id: "22222222-2222-4222-8222-222222222222",
      status: "pending",
      attemptCount: 0,
      maxAttempts: 3,
      attachmentId: "11111111-1111-4111-8111-111111111111",
      errorMessage: null,
      createdAt: "2026-10-18T00:00:00.000Z",
      updatedAt: "2026-10-18T00:00:00.000Z",
    },
  });
  const server = http.createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/original-photo.jpg") {
      response.writeHead(200, { "content-type": "image/jpeg" });
      response.end(imageBytes);
      return;
    }
    if (request.method === "GET" && request.url === "/api/ocr/jobs") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("[]");
      return;
    }
    if (
      request.method === "GET" &&
      request.url === "/api/ocr/jobs/22222222-2222-4222-8222-222222222222"
    ) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: "22222222-2222-4222-8222-222222222222",
        status: "completed",
        attemptCount: 1,
        maxAttempts: 3,
        attachmentId: "11111111-1111-4111-8111-111111111111",
        errorMessage: null,
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:01.000Z",
        result: {
          title: "Fixture title",
          content: "Fixture OCR content",
          suggestedTags: ["Receipt"],
        },
      }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/ocr") {
      response.writeHead(404).end();
      return;
    }

    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = {
      contentType: request.headers["content-type"],
      body: Buffer.concat(chunks),
    };
    calls.push(call);
    callWaiters.splice(0).forEach(({ index, resolve }) => {
      if (calls.length > index) resolve(calls[index]);
      else callWaiters.push({ index, resolve });
    });

    const result = await respond(call, calls.length - 1);
    response.writeHead(result.status, { "content-type": "application/json" });
    response.end(JSON.stringify(result.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    calls,
    baseUrl: `http://127.0.0.1:${address.port}`,
    setResponder(next) { respond = next; },
    waitForCall(index) {
      if (calls[index]) return Promise.resolve(calls[index]);
      return new Promise((resolve) => callWaiters.push({ index, resolve }));
    },
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function multipartFile(call) {
  assert.match(call.contentType, /^multipart\/form-data; boundary=/);
  const boundary = call.contentType.match(/boundary=(.+)$/)?.[1];
  assert.ok(boundary, "multipart request declares a boundary");
  const body = call.body.toString("latin1");
  const part = body.split(`--${boundary}\r\n`).find((candidate) =>
    candidate.includes('Content-Disposition: form-data; name="image"'));
  assert.ok(part, "multipart request includes the image field");
  const headerEnd = part.indexOf("\r\n\r\n");
  const headers = part.slice(0, headerEnd);
  const contents = part.slice(headerEnd + 4).split("\r\n--")[0].replace(/\r\n$/, "");
  return { headers, contents: Buffer.from(contents, "latin1") };
}

function makeHarness({ platform = "ios", fixture, picker = {}, nativeFormData = false, userId = "test-user" }) {
  const slots = [];
  let cursor = 0;
  let tree;
  let currentUserId = userId;
  const calls = { permission: [], launch: [], routes: [], nativeFiles: [] };
  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...props, children: children.length === 1 ? children[0] : children } };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (value) => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useEffect(effect) { effect(); },
  };
  React.default = React;
  React.__esModule = true;

  const pickerApi = {
    requestCameraPermissionsAsync: async () => {
      calls.permission.push("camera");
      return picker.cameraPermission ?? { granted: true };
    },
    requestMediaLibraryPermissionsAsync: async () => {
      calls.permission.push("gallery");
      return picker.galleryPermission ?? { granted: true };
    },
    launchCameraAsync: async (options) => {
      calls.launch.push({ source: "camera", options });
      return picker.cameraResult ?? { canceled: false, assets: [picker.asset] };
    },
    launchImageLibraryAsync: async (options) => {
      calls.launch.push({ source: "gallery", options });
      return picker.galleryResult ?? { canceled: false, assets: [picker.asset] };
    },
  };
  for (const [name, result] of Object.entries(picker.reject ?? {})) {
    pickerApi[name] = async (options) => {
      const source = name.includes("Camera") ? "camera" : "gallery";
      if (name.startsWith("request")) calls.permission.push(source);
      else calls.launch.push({ source, options });
      throw result;
    };
  }

  let generatedClient;
  const customFetch = compileModule(path.join(root, "../../lib/api-client-react/src/custom-fetch.ts"), {}, {
    Headers,
    Request,
    Response,
    URL,
    fetch,
  });
  customFetch.setBaseUrl(fixture?.baseUrl ?? "http://127.0.0.1:1");
  const clientDependencies = {
    "../custom-fetch": customFetch,
    "@tanstack/react-query": {
      useMutation(options) { return { mutateAsync: options.mutationFn }; },
      useQuery() { return { data: [], isLoading: false, isError: false }; },
    },
  };
  class NativeFormData extends FormData {
    append(name, value, filename) {
      if (value && typeof value === "object" && typeof value.uri === "string") {
        calls.nativeFiles.push({ fieldName: name, ...value });
        const bytes = fs.readFileSync(fileURLToPath(value.uri));
        return super.append(name, new Blob([bytes], { type: value.type }), filename ?? value.name);
      }
      return filename == null
        ? super.append(name, value)
        : super.append(name, value, filename);
    }
  }
  generatedClient = compileModule(
    path.join(root, "../../lib/api-client-react/src/generated/api.ts"),
    clientDependencies,
    {
      URLSearchParams,
      FormData: nativeFormData ? NativeFormData : FormData,
    },
  );

  const colors = {
    background: "#fff", accent: "#eee", primary: "#123456", text: "#111",
    mutedForeground: "#555", secondary: "#eee", border: "#ccc", muted: "#ddd",
    destructive: "#c00",
  };
  const module = compileModule(path.join(root, "app/(tabs)/scan.tsx"), {
    react: React,
    "react-native": {
      ActivityIndicator: "ActivityIndicator",
      Platform: { OS: platform },
      StyleSheet: { create: (styles) => styles },
      Text: "Text",
      TouchableOpacity: "TouchableOpacity",
      ScrollView: "ScrollView",
      View: "View",
    },
    "@expo/vector-icons": { Feather: "Feather" },
    "expo-haptics": {
      impactAsync() {},
      notificationAsync() {},
      ImpactFeedbackStyle: { Light: "light" },
      NotificationFeedbackType: { Success: "success", Error: "error" },
    },
    "expo-image-picker": pickerApi,
    "expo-crypto": { randomUUID: () => "33333333-3333-4333-8333-333333333333" },
    "expo-image": { Image: "Image" },
    "expo-router": {
      router: { push: (route) => calls.routes.push(route) },
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@/hooks/useColors": { useColors: () => colors },
    "@clerk/expo": { useAuth: () => ({ userId: currentUserId }) },
    "@/lib/WorkspaceProvider": { useWorkspace: () => ({ workspaceId: 1, canWrite: true }) },
    "@workspace/api-client-react": generatedClient,
  }, {
    fetch: async (input, init) => {
      // On web, the screen first fetches the picker URI into a genuine Blob.
      // All API requests continue through the real global fetch implementation.
      if (platform === "web" && input === picker.asset?.uri && !init) return fetch(input);
      return fetch(input, init);
    },
    Blob,
  });

  function render() {
    cursor = 0;
    tree = module.default();
    return tree;
  }
  function find(predicate, node = tree) {
    if (node == null || typeof node !== "object") return undefined;
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(predicate, child);
        if (found) return found;
      }
      return undefined;
    }
    if (predicate(node)) return node;
    return find(predicate, node.props?.children);
  }
  function hasText(node, text) {
    if (node === text) return true;
    if (Array.isArray(node)) return node.some((child) => hasText(child, text));
    return Boolean(node && typeof node === "object" && hasText(node.props?.children, text));
  }
  render();
  return {
    calls,
    setUserId: (nextUserId) => { currentUserId = nextUserId; },
    find,
    render,
    byId: (id) => find((node) => node.props?.testID === id),
    buttonWithText: (text) => find((node) =>
      node.type === "TouchableOpacity" && hasText(node.props?.children, text)),
    text: (text) => find((node) => node.type === "Text" && hasText(node, text)),
  };
}

function makeNativeAsset() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-scan-"));
  const filename = path.join(directory, "original photo.jpg");
  fs.writeFileSync(filename, imageBytes);
  return {
    asset: { uri: pathToFileURL(filename).href, mimeType: "image/jpeg", fileName: "original photo.jpg" },
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
  };
}

async function selectImage(harness, source) {
  await harness.buttonWithText(source === "camera" ? "Zrób zdjęcie" : "Wybierz z galerii").props.onPress();
  harness.render();
  assert.ok(harness.byId("scan-analyze"), `${source} image selection opens the preview`);
}

test("native camera and gallery permission denials stop before opening the picker", async (t) => {
  for (const source of ["camera", "gallery"]) {
    await t.test(`${source} denial`, async () => {
      const picker = source === "camera"
        ? { cameraPermission: { granted: false } }
        : { galleryPermission: { granted: false } };
      const h = makeHarness({ picker });
      const button = h.buttonWithText(source === "camera" ? "Zrób zdjęcie" : "Wybierz z galerii");
      await button.props.onPress();
      h.render();
      assert.deepEqual(h.calls.permission, [source]);
      assert.equal(h.calls.launch.length, 0);
      assert.ok(h.text(source === "camera" ? "Brak uprawnień do kamery." : "Brak uprawnień do galerii."));
    });
  }
});

test("native camera and gallery cancellations leave the picker screen unchanged", async (t) => {
  for (const source of ["camera", "gallery"]) {
    await t.test(`${source} cancellation`, async () => {
      const picker = source === "camera"
        ? { cameraResult: { canceled: true, assets: [] } }
        : { galleryResult: { canceled: true, assets: [] } };
      const h = makeHarness({ picker });
      await h.buttonWithText(source === "camera" ? "Zrób zdjęcie" : "Wybierz z galerii").props.onPress();
      h.render();
      assert.deepEqual(h.calls.launch.map((call) => call.source), [source]);
      assert.equal(h.byId("scan-analyze"), undefined);
      assert.equal(h.calls.routes.length, 0);
      assert.equal(h.text("Nie udało się wybrać zdjęcia."), undefined);
    });
  }
});

test("permission and native picker exceptions are surfaced without losing the screen", async (t) => {
  const cases = [
    {
      label: "camera permission rejection",
      source: "camera",
      reject: { requestCameraPermissionsAsync: new Error("permission API failed") },
    },
    {
      label: "gallery permission rejection",
      source: "gallery",
      reject: { requestMediaLibraryPermissionsAsync: new Error("permission API failed") },
    },
    {
      label: "camera picker rejection",
      source: "camera",
      reject: { launchCameraAsync: new Error("picker failed") },
    },
    {
      label: "gallery picker rejection",
      source: "gallery",
      reject: { launchImageLibraryAsync: new Error("picker failed") },
    },
  ];
  for (const scenario of cases) {
    await t.test(scenario.label, async () => {
      const h = makeHarness({
        picker: {
          asset: { uri: "file:///never-used.jpg", mimeType: "image/jpeg" },
          reject: scenario.reject,
        },
      });
      const button = h.buttonWithText(scenario.source === "camera" ? "Zrób zdjęcie" : "Wybierz z galerii");
      await button.props.onPress();
      h.render();
      assert.ok(h.text("Nie udało się wybrać zdjęcia."));
      assert.equal(h.byId("scan-analyze"), undefined);
      assert.equal(h.calls.routes.length, 0);
      assert.deepEqual(h.calls.permission, [scenario.source]);
      assert.equal(h.calls.launch.length, scenario.label.includes("picker") ? 1 : 0);
    });
  }
});

test("native URI descriptor becomes an image multipart upload and the original URI reaches review", async () => {
  const fixture = await createFixture();
  const file = makeNativeAsset();
  try {
    const h = makeHarness({
      fixture,
      nativeFormData: true,
      picker: { asset: file.asset },
    });
    await selectImage(h, "camera");
    await h.byId("scan-analyze").props.onPress();
    h.render();

    assert.equal(h.calls.nativeFiles.length, 1);
    assert.deepEqual(
      {
        fieldName: h.calls.nativeFiles[0].fieldName,
        name: h.calls.nativeFiles[0].name,
        uri: h.calls.nativeFiles[0].uri,
        type: h.calls.nativeFiles[0].type,
      },
      { fieldName: "image", name: "scan.jpg", uri: file.asset.uri, type: "image/jpeg" },
    );
    assert.equal(fixture.calls.length, 1);
    const uploaded = multipartFile(fixture.calls[0]);
    assert.match(uploaded.headers, /name="image"; filename="scan\.jpg"/);
    assert.match(uploaded.headers, /Content-Type: image\/jpeg/i);
    assert.deepEqual(uploaded.contents, imageBytes);
    assert.match(fixture.calls[0].body.toString("utf8"), /name="idempotencyKey"/);
    assert.equal(h.calls.routes.length, 1);
    assert.equal(JSON.stringify(h.calls.routes[0]), JSON.stringify({
      pathname: "/verify",
      params: {
        workspaceId: "1",
        accountId: "test-user",
        imageUri: file.asset.uri,
        ocrTitle: "Fixture title",
        ocrContent: "Fixture OCR content",
        ocrSuggestedTags: '["Receipt"]',
        attachmentId: "11111111-1111-4111-8111-111111111111",
        ocrJobId: "22222222-2222-4222-8222-222222222222",
      },
    }));
  } finally {
    file.cleanup();
    await fixture.close();
  }
});

test("changing accounts clears the selected private scan before it can be submitted", async () => {
  const file = makeNativeAsset();
  try {
    const h = makeHarness({ picker: { asset: file.asset } });
    await selectImage(h, "gallery");
    assert.ok(h.byId("scan-analyze"));

    h.setUserId("another-user");
    h.render();
    h.render(); // useEffect's state reset triggers a follow-up React render.

    assert.equal(h.byId("scan-analyze"), undefined);
    assert.ok(h.buttonWithText("Wybierz z galerii"));
    assert.equal(h.calls.routes.length, 0);
  } finally {
    file.cleanup();
  }
});

test("browser reads the selected URI as a real Blob and generated OCR client posts real FormData", async () => {
  const fixture = await createFixture();
  const uri = `${fixture.baseUrl}/original-photo.jpg`;
  try {
    const h = makeHarness({
      fixture,
      platform: "web",
      picker: { asset: { uri, mimeType: "image/jpeg", fileName: "original-photo.jpg" } },
    });
    await selectImage(h, "gallery");
    await h.byId("scan-analyze").props.onPress();

    assert.equal(fixture.calls.length, 1);
    const uploaded = multipartFile(fixture.calls[0]);
    assert.match(uploaded.headers, /name="image"; filename="blob"/);
    assert.match(uploaded.headers, /Content-Type: image\/jpeg/i);
    assert.deepEqual(uploaded.contents, imageBytes);
    assert.equal(h.calls.routes[0].params.imageUri, uri);
    assert.equal(h.calls.routes[0].params.ocrTitle, "Fixture title");
  } finally {
    await fixture.close();
  }
});

test("OCR failure keeps the selected image available and a retry reaches the generated API client", async () => {
  const fixture = await createFixture();
  const file = makeNativeAsset();
  fixture.setResponder(async (_call, index) => index === 0
    ? { status: 502, body: { error: "OCR fixture unavailable" } }
    : { status: 202, body: {
        id: "22222222-2222-4222-8222-222222222222",
        status: "pending",
        attemptCount: 0,
        maxAttempts: 3,
        attachmentId: "11111111-1111-4111-8111-111111111111",
        errorMessage: null,
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
      } });
  try {
    const h = makeHarness({
      fixture,
      nativeFormData: true,
      picker: { asset: file.asset },
    });
    await selectImage(h, "gallery");
    await h.byId("scan-analyze").props.onPress();
    h.render();
    assert.ok(h.text("HTTP 502 Bad Gateway: OCR fixture unavailable"));
    assert.ok(h.byId("scan-analyze"));
    assert.equal(h.byId("scan-analyze").props.disabled, false);
    assert.equal(h.calls.routes.length, 0);
    assert.equal(h.calls.nativeFiles.length, 1);

    await h.byId("scan-analyze").props.onPress();
    assert.equal(fixture.calls.length, 2);
    assert.equal(h.calls.nativeFiles.length, 2);
    assert.equal(h.calls.routes[0].params.imageUri, file.asset.uri);
    assert.equal(h.calls.routes[0].params.ocrTitle, "Fixture title");
  } finally {
    file.cleanup();
    await fixture.close();
  }
});

test("duplicate analyze presses during an in-flight OCR request send only one multipart request", async () => {
  const fixture = await createFixture();
  const file = makeNativeAsset();
  let finishResponse;
  fixture.setResponder(() => new Promise((resolve) => { finishResponse = resolve; }));
  try {
    const h = makeHarness({
      fixture,
      nativeFormData: true,
      picker: { asset: file.asset },
    });
    await selectImage(h, "camera");
    const analyze = h.byId("scan-analyze").props.onPress;
    const inFlight = analyze();
    await fixture.waitForCall(0);
    await analyze();
    h.render();
    assert.equal(h.byId("scan-analyze").props.disabled, true);
    assert.equal(fixture.calls.length, 1);
    assert.equal(h.calls.nativeFiles.length, 1);

    finishResponse({
      status: 202,
      body: {
        id: "22222222-2222-4222-8222-222222222222",
        status: "pending",
        attemptCount: 0,
        maxAttempts: 3,
        attachmentId: "11111111-1111-4111-8111-111111111111",
        errorMessage: null,
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
      },
    });
    await inFlight;
    assert.equal(h.calls.routes.length, 1);
    assert.equal(fixture.calls.length, 1);
  } finally {
    file.cleanup();
    await fixture.close();
  }
});