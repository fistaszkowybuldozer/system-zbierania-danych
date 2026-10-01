import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// Exercise the screen's real state and handlers, mocking only native/API boundaries.
function screenHarness(params = {}, options = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const calls = { saved: [], routes: [], invalidated: [] };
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
    useEffect(fn) { effects.push(fn); },
  };
  const mocks = {
    react: React,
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
      router: { dismissAll() {}, replace: (route) => calls.routes.push(route) },
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    "@tanstack/react-query": {
      useQueryClient: () => ({
        invalidateQueries: async (query) => { calls.invalidated.push(query); },
      }),
    },
    "@/components/KeyboardAwareScrollViewCompat": { KeyboardAwareScrollViewCompat: "ScrollView" },
    "@/components/TagPicker": { TagPicker: "TagPicker" },
    "@/hooks/useColors": { useColors: () => ({ primary: "#0072f5" }) },
    "@workspace/api-client-react": {
      getListRecordsQueryKey: () => ["/api/records"],
      useListTags: () => ({
        data: options.tags ?? [],
        isLoading: false,
        isError: false,
        refetch() {},
      }),
      useCreateRecord: () => ({
        isPending: false,
        async mutateAsync(payload) {
          calls.saved.push(payload);
          return options.save ? options.save(payload) : { id: 1 };
        },
      }),
    },
  };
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
    tree = module.exports.default();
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
    return find(predicate, node.props?.children);
  }
  render();
  render();
  return { calls, render, find,
    byId: (id) => find((node) => node.props?.testID === id) };
}

test("shows original photo and saves corrected fields with source mobile and selected tags", async () => {
  const h = screenHarness({
    imageUri: "file:///document.jpg", ocrTitle: "OCR title", ocrContent: "OCR content",
    ocrSuggestedTags: '["faktura","Unknown"]',
  }, { tags: [{ id: 7, name: "Faktura", color: "#000" }, { id: 8, name: "Raport", color: "#000" }] });
  assert.equal(h.byId("verify-photo").props.source.uri, "file:///document.jpg");
  h.byId("verify-title").props.onChangeText(" Poprawiony tytuł ");
  h.byId("verify-content").props.onChangeText(" Poprawiona treść ");
  h.find((n) => n.type === "TagPicker").props.onToggle(8);
  h.render();
  await h.byId("verify-save").props.onPress();
  assert.equal(JSON.stringify(h.calls.saved), JSON.stringify([{
    data: { title: "Poprawiony tytuł", content: "Poprawiona treść", source: "mobile", tagIds: [7, 8] },
  }]));
  assert.deepEqual(h.calls.routes, ["/"]);
  assert.equal(h.calls.invalidated.length, 1);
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

test("duplicate presses are blocked and inputs freeze during saving", async () => {
  let resolve;
  const h = screenHarness({ ocrTitle: "Title" }, {
    save: () => new Promise((done) => { resolve = done; }),
  });
  const press = h.byId("verify-save").props.onPress;
  const saving = press();
  await press();
  h.render();
  assert.equal(h.calls.saved.length, 1);
  assert.equal(h.byId("verify-title").props.editable, false);
  assert.equal(h.byId("verify-content").props.editable, false);
  assert.equal(h.find((n) => n.type === "TagPicker").props.disabled, true);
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
  const picker = () => h.find((n) => n.type === "TagPicker");
  assert.equal(JSON.stringify(picker().props.selected), "[7]");
  picker().props.onToggle(7);
  h.render();
  h.render();
  assert.equal(JSON.stringify(picker().props.selected), "[]");
});