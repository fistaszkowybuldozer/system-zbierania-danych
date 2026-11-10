import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const isTagPicker = (node) => node.type?.name === "TagPicker";

function loadTagPicker(React) {
  const source = fs.readFileSync(path.join(root, "components/TagPicker.tsx"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
      esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    React,
    module,
    exports: module.exports,
    require: (name) => {
      if (name === "@expo/vector-icons") return { Feather: "Feather" };
      if (name === "react-native") return {
        StyleSheet: { create: (styles) => styles },
        Text: "Text",
        TouchableOpacity: "TouchableOpacity",
        View: "View",
      };
      if (name === "@/hooks/useColors") {
        return { useColors: () => ({ border: "#ddd", muted: "#eee", mutedForeground: "#666" }) };
      }
      assert.fail(`Unexpected TagPicker dependency ${name}`);
    },
  });
  return module.exports.TagPicker;
}

function keyboardCompat(platformOS) {
  const source = fs.readFileSync(
    path.join(root, "components/KeyboardAwareScrollViewCompat.tsx"), "utf8"
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
      esModuleInterop: true },
  }).outputText;
  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...props, children } };
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    React,
    module,
    exports: module.exports,
    require: (name) => {
      if (name === "react-native-keyboard-controller") {
        return { KeyboardAwareScrollView: "KeyboardAwareScrollView" };
      }
      if (name === "react-native") {
        // Node cannot mount platform-native scroll views. Mock only the platform
        // selector and host component types to exercise the compat branch/props.
        return { Platform: { OS: platformOS }, ScrollView: "ScrollView" };
      }
      assert.fail(`Unexpected keyboard compatibility dependency ${name}`);
    },
  });
  return module.exports.KeyboardAwareScrollViewCompat;
}

// Exercise the screen's real state and handlers, mocking only native/API boundaries.
function screenHarness(params = {}, options = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let effectCursor = 0;
  const effectSlots = [];
  const calls = { saved: [], routes: [], dismissed: 0, tagRetries: 0 };
  const tagPicker = loadTagPicker({
    createElement(type, props, ...children) {
      return { type, props: { ...props, children } };
    },
  });
  const state = {
    tags: options.tags ?? [],
    tagsError: options.tagsError ?? false,
    tagsLoading: options.tagsLoading ?? false,
    isOnline: options.isOnline ?? true,
  };
  const React = {
    createElement(type, props, ...children) {
      return { type, props: { ...props, children } };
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
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useEffect(fn, dependencies) {
      const index = effectCursor++;
      const previous = effectSlots[index];
      const changed = !previous || !dependencies ||
        dependencies.length !== previous.dependencies.length ||
        dependencies.some((dependency, i) => !Object.is(dependency, previous.dependencies[i]));
      if (!changed) return;
      effects.push(() => {
        previous?.cleanup?.();
        const cleanup = fn();
        effectSlots[index] = { dependencies, cleanup };
      });
    },
  };
  const mocks = {
    "@/lib/WorkspaceProvider": { useWorkspace: () => ({ workspaceId: 1 }) },
    "@/lib/useWorkspaceDraft": { useWorkspaceDraft: (_key, initial) => {
      const [draft, setDraft] = React.useState(initial);
        return { draft, setDraft, ready: true, error: null, clear: async () => {} };
    } },
    react: React,
    "@clerk/expo": {
      useAuth: () => ({
        getToken: options.getToken ?? (async () => "test-session-token"),
      }),
    },
    "react-native": {
      ...Object.fromEntries(["ActivityIndicator", "Image", "Modal", "ScrollView", "Text",
        "TextInput", "TouchableOpacity", "View"].map((name) => [name, name])),
      StyleSheet: { create: (styles) => styles },
      useWindowDimensions: () => ({ width: 402, height: 874 }),
    },
    "@expo/vector-icons": { Feather: "Feather" },
    "expo-haptics": { notificationAsync() {}, NotificationFeedbackType: {} },
    "expo-router": {
      useLocalSearchParams: () => params,
      router: {
        dismissAll() { calls.dismissed++; },
        replace: (route) => calls.routes.push(route),
      },
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    "@/components/KeyboardAwareScrollViewCompat": { KeyboardAwareScrollViewCompat: "ScrollView" },
    "@/components/TagPicker": { TagPicker: tagPicker },
    "@/hooks/useColors": { useColors: () => ({ primary: "#0072f5" }) },
    "@/lib/OfflineRecordsProvider": {
      useOfflineRecords: () => ({
        tags: state.tags,
        tagsError: state.tagsError,
        tagsLoading: state.tagsLoading,
        async retryTags() {
          calls.tagRetries++;
          return options.retryTags?.();
        },
        ready: options.ready ?? true,
        storageError: options.storageError ?? null,
        isOnline: state.isOnline,
        async enqueue(data) {
          calls.saved.push(data);
          return options.save ? options.save(data) : undefined;
        },
      }),
    },
  };
  mocks["@/components/RecordLocationInput"] = { RecordLocationInput: "RecordLocationInput" };
  const source = fs.readFileSync(path.join(root, "app/verify.tsx"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
      esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module, exports: module.exports,
    require: (name) => {
      assert.ok(name in mocks, `Unexpected dependency ${name}`);
      return mocks[name];
    },
  });
  let tree;
  function render() {
    cursor = 0;
    effects = [];
    effectCursor = 0;
    tree = module.exports.default();
    while (typeof tree?.type === "function") tree = tree.type(tree.props);
    effects.forEach((fn) => fn());
    return tree;
  }
  function find(predicate, node = tree) {
    if (!node || typeof node !== "object") return undefined;
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(predicate, child);
        if (found) return found;
      }
      return undefined;
    }
    if (predicate(node)) return node;
    if (typeof node.type === "function") {
      return find(predicate, node.type(node.props));
    }
    return find(predicate, node.props?.children);
  }
  render();
  render();
  return { calls, render, find,
    byId: (id) => find((node) => node.props?.testID === id),
    setTagState(next) {
      if (next.tags !== undefined) state.tags = next.tags;
      if (next.tagsError !== undefined) state.tagsError = next.tagsError;
      if (next.tagsLoading !== undefined) state.tagsLoading = next.tagsLoading;
      if (next.isOnline !== undefined) state.isOnline = next.isOnline;
    } };
}

test("shows original photo and saves corrected fields with source mobile and selected tags", async () => {
  const h = screenHarness({
    imageUri: "file:///document.jpg", ocrTitle: "OCR title", ocrContent: "OCR content",
    ocrSuggestedTags: '["faktura","Unknown"]',
  }, { tags: [{ id: 7, name: "Faktura", color: "#000" }, { id: 8, name: "Raport", color: "#000" }] });
  assert.equal(h.byId("verify-photo").props.source.uri, "file:///document.jpg");
  h.byId("verify-title").props.onChangeText(" Poprawiony tytuł ");
  h.byId("verify-content").props.onChangeText(" Poprawiona treść ");
  h.find(isTagPicker).props.onToggle(8);
  h.render();
  await h.byId("verify-save").props.onPress();
  assert.equal(JSON.stringify(h.calls.saved), JSON.stringify([
    { title: "Poprawiony tytuł", content: "Poprawiona treść", location: null, source: "mobile", tagIds: [7, 8] },
  ]));
  assert.deepEqual(h.calls.routes, ["/"]);
  assert.equal(h.calls.dismissed, 1);
});

test("reopened OCR jobs wait for auth and use it for the original and zoomed photo", async () => {
  let resolveToken;
  const tokenPromise = new Promise((resolve) => { resolveToken = resolve; });
  const imageUri = "https://app.example/api/ocr/jobs/job-123/image";
  const h = screenHarness({
    imageUri,
    ocrJobId: "job-123",
    attachmentId: "attachment-123",
    ocrTitle: "Recovered OCR result",
    ocrContent: "Recovered text",
  }, { getToken: () => tokenPromise });

  assert.equal(h.byId("verify-photo"), undefined);
  assert.ok(h.byId("verify-photo-loading"));

  resolveToken("private-image-token");
  await tokenPromise;
  await new Promise((resolve) => setImmediate(resolve));
  h.render();
  h.render();

  const expectedSource = {
    uri: imageUri,
    headers: { Authorization: "Bearer private-image-token", "X-Workspace-Id": "1" },
  };
  assert.equal(JSON.stringify(h.byId("verify-photo").props.source), JSON.stringify(expectedSource));
  assert.equal(h.byId("verify-title").props.value, "Recovered OCR result");
  h.byId("verify-photo-zoom").props.onPress();
  h.render();
  assert.equal(JSON.stringify(h.byId("verify-zoom-photo").props.source), JSON.stringify(expectedSource));
});

test("rejects whitespace-only title without sending a record", async () => {
  const h = screenHarness({ ocrTitle: "   " });
  await h.byId("verify-save").props.onPress();
  h.render();
  assert.equal(h.calls.saved.length, 0);
  assert.ok(h.byId("verify-error"));
});

test("failed save keeps corrections and allows retry", async () => {
  let attempts = 0;
  const h = screenHarness({ ocrTitle: "Title" }, {
    save: async () => { if (++attempts === 1) throw new Error("offline"); },
  });
  h.byId("verify-content").props.onChangeText("Corrected content");
  h.render();
  await h.byId("verify-save").props.onPress();
  h.render();
  assert.equal(h.byId("verify-content").props.value, "Corrected content");
  assert.equal(h.byId("verify-save").props.disabled, false);
  assert.deepEqual(h.calls.routes, []);
  await h.byId("verify-save").props.onPress();
  assert.equal(h.calls.saved.length, 2);
});

test("offline save is queued locally and exits the review screen", async () => {
  const h = screenHarness({ ocrTitle: "Offline document" }, { isOnline: false });
  h.byId("verify-content").props.onChangeText("Saved without a connection");
  h.render();
  await h.byId("verify-save").props.onPress();
  assert.equal(h.calls.saved[0].title, "Offline document");
  assert.equal(h.calls.saved[0].content, "Saved without a connection");
  assert.deepEqual(h.calls.routes, ["/"]);
});

test("save is blocked and the persistence problem is shown until local storage is available", async () => {
  const h = screenHarness({ ocrTitle: "Keep this" }, { storageError: "Storage unavailable" });
  assert.equal(h.byId("verify-save").props.disabled, true);
  assert.ok(h.byId("verify-storage-error"));
  await h.byId("verify-save").props.onPress();
  assert.equal(h.calls.saved.length, 0);
});

test("duplicate presses are blocked and inputs freeze during saving", async () => {
  let resolve;
  const h = screenHarness({ ocrTitle: "Title" }, {
    tags: [{ id: 7, name: "Faktura", color: "#000" }],
    save: () => new Promise((done) => { resolve = done; }),
  });
  const press = h.byId("verify-save").props.onPress;
  const saving = press();
  await press();
  h.render();
  assert.equal(h.calls.saved.length, 1);
  assert.equal(h.byId("verify-title").props.editable, false);
  assert.equal(h.byId("verify-content").props.editable, false);
  assert.equal(h.find(isTagPicker).props.disabled, true);
  resolve();
  await saving;
});

test("malformed suggestions and missing photo do not prevent correction", () => {
  for (const raw of ["bad JSON", "null", "{}", '[null,2,"Faktura"]']) {
    const h = screenHarness({ ocrSuggestedTags: raw });
    assert.ok(h.byId("verify-title"));
    assert.ok(h.byId("verify-photo-missing"));
  }
});

test("manual deselection is not reapplied by automatic tag selection", () => {
  const h = screenHarness({ ocrSuggestedTags: '["Faktura"]' }, {
    tags: [{ id: 7, name: "Faktura", color: "#000" }],
  });
  const picker = () => h.find(isTagPicker);
  assert.equal(JSON.stringify(picker().props.selected), "[7]");
  picker().props.onToggle(7);
  h.render();
  h.render();
  assert.equal(JSON.stringify(picker().props.selected), "[]");
});

test("photo can be enlarged and a failed image falls back without losing OCR edits", () => {
  const h = screenHarness({
    imageUri: "file:///document.jpg",
    ocrTitle: "OCR title",
    ocrContent: "OCR content",
  });
  h.byId("verify-title").props.onChangeText("Corrected title");
  h.byId("verify-photo-zoom").props.onPress();
  h.render();
  let modal = h.find((node) => node.type === "Modal");
  assert.equal(modal.props.visible, true);
  assert.equal(h.byId("verify-zoom-close").props.accessibilityLabel, "Zamknij powiększenie");
  const zoomImage = h.find((node) =>
    node.type === "Image" && node.props.accessibilityLabel === "Powiększone zdjęcie dokumentu"
  );
  assert.equal(zoomImage.props.source.uri, "file:///document.jpg");
  assert.equal(
    h.find((node) => node.type === "ScrollView" && node.props.maximumZoomScale === 4)
      .props.maximumZoomScale,
    4
  );
  h.byId("verify-zoom-close").props.onPress();
  h.render();
  modal = h.find((node) => node.type === "Modal");
  assert.equal(modal.props.visible, false);

  h.byId("verify-photo").props.onError();
  h.render();
  assert.ok(h.byId("verify-photo-missing"));
  assert.equal(h.byId("verify-title").props.value, "Corrected title");
  assert.equal(h.byId("verify-content").props.value, "OCR content");
});

test("tag-query retry preserves cached tags, edits, and the photo without blocking save", async () => {
  const cachedTags = [{ id: 8, name: "Cached tag", color: "#123456" }];
  let finishRetry;
  const retryPromise = new Promise((resolve) => { finishRetry = resolve; });
  const h = screenHarness({
    imageUri: "file:///preserved-photo.jpg",
    ocrTitle: "Initial title",
    ocrContent: "Initial content",
  }, {
    isOnline: false,
    tags: cachedTags,
    tagsError: true,
    retryTags: () => retryPromise,
  });
  h.byId("verify-title").props.onChangeText("Edited title");
  h.byId("verify-content").props.onChangeText("Edited content");
  h.render();
  assert.ok(h.byId("verify-tags-error"));
  assert.ok(h.byId("tag-chip-8"));
  assert.equal(h.byId("verify-save").props.disabled, false);

  const retry = h.byId("verify-tags-retry");
  assert.equal(retry.props.disabled, false);
  retry.props.onPress();
  assert.equal(h.calls.tagRetries, 1);
  h.setTagState({ tagsLoading: true });
  h.render();
  assert.equal(h.byId("verify-tags-retry").props.disabled, true);
  assert.equal(h.byId("verify-save").props.disabled, false);

  finishRetry();
  await retryPromise;
  h.setTagState({
    tagsError: false,
    tagsLoading: false,
    tags: [...cachedTags, { id: 9, name: "Umowa", color: "#654321" }],
  });
  h.render();
  h.render();
  assert.equal(h.byId("verify-title").props.value, "Edited title");
  assert.equal(h.byId("verify-content").props.value, "Edited content");
  assert.equal(h.byId("verify-photo").props.source.uri, "file:///preserved-photo.jpg");
  assert.ok(h.byId("tag-chip-8"));
  assert.ok(h.byId("tag-chip-9"));
  assert.equal(h.byId("verify-save").props.disabled, false);
});

test("keyboard props are preserved on iOS, Android, and the web compatibility branch", () => {
  for (const platform of ["ios", "android", "web"]) {
    const Scroll = keyboardCompat(platform);
    const tree = Scroll({
      children: "review form",
      bottomOffset: 16,
      contentContainerStyle: { paddingBottom: 24 },
    });
    assert.equal(tree.type, platform === "web" ? "ScrollView" : "KeyboardAwareScrollView");
    assert.equal(tree.props.keyboardShouldPersistTaps, "handled");
    assert.equal(tree.props.bottomOffset, 16);
    assert.deepEqual(tree.props.contentContainerStyle, { paddingBottom: 24 });
    assert.deepEqual(tree.props.children, ["review form"]);
  }
});