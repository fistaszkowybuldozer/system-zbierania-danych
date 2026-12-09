import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const compile = (file) => ts.transpileModule(
  fs.readFileSync(path.join(root, file), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  },
).outputText;

const colors = {
  background: "#fff",
  border: "#ccc",
  card: "#f8f8f8",
  destructive: "#b00020",
  destructiveForeground: "#fff",
  muted: "#eee",
  mutedForeground: "#666",
  primary: "#1769aa",
  primaryForeground: "#fff",
  radius: 8,
  text: "#111",
};

const tags = [
  { id: 7, name: "Faktura", color: "#345678" },
  { id: 8, name: "Umowa", color: "#789abc" },
];

const originalRecord = {
  id: "failed-42",
  data: {
    title: "Pierwotny tytuł",
    content: "Pierwotna treść",
    source: "mobile",
    tagIds: [7, 99],
    extraField: "preserve me",
  },
  createdAt: "2025-02-03T04:05:06.000Z",
  status: "error",
  error: "server rejected it",
};

function makeHarness() {
  let currentFrame;
  const instances = new Map();
  const seen = new Set();

  const React = {
    __esModule: true,
    createElement(type, props, ...children) {
      const nextProps = { ...(props ?? {}) };
      if (children.length === 1) nextProps.children = children[0];
      else if (children.length > 1) nextProps.children = children;
      return { type, props: nextProps };
    },
    useState(initial) {
      const frame = currentFrame;
      const index = frame.cursor++;
      if (!(index in frame.instance.slots)) {
        frame.instance.slots[index] = typeof initial === "function" ? initial() : initial;
      }
      return [
        frame.instance.slots[index],
        (next) => {
          frame.instance.slots[index] = typeof next === "function"
            ? next(frame.instance.slots[index])
            : next;
        },
      ];
    },
    useRef(initial) {
      const frame = currentFrame;
      const index = frame.cursor++;
      if (!(index in frame.instance.slots)) frame.instance.slots[index] = { current: initial };
      return frame.instance.slots[index];
    },
  };
  React.default = React;

  const rn = {
    ActivityIndicator: "ActivityIndicator",
    Alert: { alert() {} },
    FlatList: "FlatList",
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Modal: "Modal",
    Platform: { OS: "android" },
    RefreshControl: "RefreshControl",
    ScrollView: "ScrollView",
    StyleSheet: { create: (value) => value },
    Text: "Text",
    TextInput: "TextInput",
    TouchableOpacity: "TouchableOpacity",
    View: "View",
  };
  const useColors = () => colors;
  const safeArea = { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) };
  const moduleCache = new Map();
  let vmContext;

  function load(file, dependencies) {
    if (moduleCache.has(file)) return moduleCache.get(file).exports;
    const loaded = { exports: {} };
    moduleCache.set(file, loaded);
    const context = vm.createContext({
      module: loaded,
      exports: loaded.exports,
      React,
      require(name) {
        if (name === "react") return React;
        if (name === "react-native") return rn;
        if (name === "@/hooks/useColors") return { useColors };
        if (name === "react-native-safe-area-context") return safeArea;
        if (name in dependencies) return dependencies[name];
        assert.fail(`Unexpected dependency ${name} in ${file}`);
      },
    });
    vmContext = context;
    vm.runInContext(compile(file), context, { filename: file });
    return loaded.exports;
  }

  const tagPicker = load("components/TagPicker.tsx", {
    "@expo/vector-icons": { Feather: "Feather" },
  }).TagPicker;
  const editor = load("components/FailedRecordEditor.tsx", {
    "@expo/vector-icons": { Feather: "Feather" },
    "@/components/TagPicker": { TagPicker: tagPicker },
    "@/components/RecordLocationInput": { RecordLocationInput: load("components/RecordLocationInput.tsx", {}).RecordLocationInput },
    "@/components/ObjectForm": { ObjectForm: "ObjectForm" },
    "@workspace/api-client-react/forms": { validateValues: () => {} },
  }).FailedRecordEditor;

  function visit(node, keyPath) {
    if (node == null || typeof node === "boolean") return node;
    if (Array.isArray(node)) return node.map((child, index) => visit(child, `${keyPath}.${index}`));
    if (typeof node !== "object") return node;
    if (typeof node.type === "function") {
      const instanceKey = `${keyPath}:${node.type.name}:${node.props?.key ?? ""}`;
      let instance = instances.get(instanceKey);
      if (!instance) {
        instance = { slots: [] };
        instances.set(instanceKey, instance);
      }
      seen.add(instanceKey);
      const previousFrame = currentFrame;
      currentFrame = { instance, cursor: 0 };
      let child;
      try {
        child = node.type(node.props ?? {});
      } finally {
        currentFrame = previousFrame;
      }
      return visit(child, `${keyPath}.render`);
    }

    const props = { ...(node.props ?? {}) };
    let children = props.children;
    if (node.type === rn.FlatList) {
      const rows = [];
      if (props.ListHeaderComponent != null) rows.push(visit(props.ListHeaderComponent, `${keyPath}.header`));
      for (const [index, item] of (props.data ?? []).entries()) {
        rows.push(visit(props.renderItem({ item, index }), `${keyPath}.item.${index}`));
      }
      if ((props.data ?? []).length === 0 && props.ListEmptyComponent != null) {
        rows.push(visit(props.ListEmptyComponent, `${keyPath}.empty`));
      }
      children = rows;
    } else if (children !== undefined) {
      children = visit(children, `${keyPath}.children`);
    }
    props.children = children;
    return { type: node.type, props };
  }

  let tree;
  return {
    React,
    editor,
    colors,
    makeError(message) {
      return vm.runInContext(`new Error(${JSON.stringify(message)})`, vmContext);
    },
    render(element) {
      seen.clear();
      tree = visit(element, "root");
      for (const key of instances.keys()) if (!seen.has(key)) instances.delete(key);
      return tree;
    },
    get tree() {
      return tree;
    },
    home(offlineRecords) {
      const calls = { edits: [] };
      const provider = {
        items: [offlineRecords],
        ready: true,
        storageError: null,
        isSyncing: false,
        isOnline: false,
        sync: async () => {},
        retry: async () => {},
        edit: async (...args) => { calls.edits.push(args); },
        remove: async () => {},
        tags,
        tagsError: false,
        tagsLoading: false,
        retryTags: async () => {},
      };
      const router = { push() {} };
      const home = load("app/(tabs)/index.tsx", {
        "@clerk/expo": { useAuth: () => ({ signOut: async () => {} }) },
        "@expo/vector-icons": { Feather: "Feather" },
        "expo-haptics": { impactAsync: async () => {}, ImpactFeedbackStyle: { Light: 1, Medium: 2 } },
        "expo-router": { router },
        "@/components/RecordCard": { RecordCard: "RecordCard" },
        "@/components/FailedRecordEditor": { FailedRecordEditor: editor },
        "@/lib/OfflineRecordsProvider": { useOfflineRecords: () => provider },
        "@/lib/push-device": {
          getCurrentExpoPushToken: async () => null,
          getExpoProjectId: () => null,
          saveExpoPushToken: async () => {},
        },
        "@/lib/work": {
          formatWorkDeadline: () => "",
          WORK_DEADLINE_LABELS: { overdue: "Po terminie", due_soon: "Zbliża się", upcoming: "Zaplanowane", none: "Bez terminu", closed: "Zamknięte" },
          WORK_PRIORITY_LABELS: { low: "Niski", normal: "Normalny", high: "Wysoki", urgent: "Pilny" },
        },
        "@workspace/api-client-react": {
          useListRecords: () => ({ data: undefined, isLoading: false, isError: false, refetch: async () => {} }),
          useListNotifications: () => ({ data: undefined, refetch: async () => {} }),
          useGetMyTasks: () => ({ data: undefined }),
          useUpdateNotificationPushToken: () => ({ mutateAsync: async () => ({ enabled: false }) }),
        },
      }).default;
      return { home, calls, provider };
    },
  };
}

function findByTestId(node, testID) {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testID);
      if (found) return found;
    }
    return undefined;
  }
  if (node.props?.testID === testID) return node;
  return findByTestId(node.props?.children, testID);
}

function findAllByTestId(node, testID, found = []) {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) findAllByTestId(child, testID, found);
    return found;
  }
  if (node.props?.testID === testID) found.push(node);
  findAllByTestId(node.props?.children, testID, found);
  return found;
}

function textContent(node) {
  if (node == null) return "";
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (typeof node !== "object") return String(node);
  return textContent(node.props?.children);
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let index = 0; index < 12; index++) await Promise.resolve();
}

function editorProps(overrides = {}) {
  return {
    record: originalRecord,
    tags,
    tagsError: false,
    tagsLoading: false,
    retryTags: async () => {},
    edit: async () => {},
    onClose() {},
    ...overrides,
  };
}

test("initial draft mirrors title, content, selected tags and visibly preserves missing tag ids", async () => {
  const h = makeHarness();
  h.render(h.React.createElement(h.editor, editorProps()));

  assert.equal(findByTestId(h.tree, "offline-edit-title").props.value, "Pierwotny tytuł");
  assert.equal(findByTestId(h.tree, "offline-edit-content").props.value, "Pierwotna treść");
  assert.equal(findByTestId(h.tree, "tag-chip-7").props.accessibilityState.checked, true);
  assert.equal(findByTestId(h.tree, "tag-chip-8").props.accessibilityState.checked, false);
  assert.ok(findByTestId(h.tree, "offline-edit-remove-tag-99"));

  const calls = [];
  const h2 = makeHarness();
  h2.render(h2.React.createElement(h2.editor, editorProps({
    edit: async (...args) => calls.push(args),
  })));
  findByTestId(h2.tree, "offline-edit-save").props.onPress();
  await flush();
  assert.deepEqual(plain(calls[0]), [
    "failed-42",
    { ...originalRecord.data, content: "Pierwotna treść", tagIds: [7, 99] },
  ]);
});

test("a missing tag is removed only by the explicit removal control", async () => {
  const h = makeHarness();
  let saved;
  h.render(h.React.createElement(h.editor, editorProps({
    edit: async (_id, data) => { saved = data; },
  })));
  findByTestId(h.tree, "offline-edit-remove-tag-99").props.onPress();
  h.render(h.React.createElement(h.editor, editorProps({
    edit: async (_id, data) => { saved = data; },
  })));
  assert.equal(findByTestId(h.tree, "offline-edit-remove-tag-99"), undefined);
  findByTestId(h.tree, "offline-edit-save").props.onPress();
  await flush();
  assert.deepEqual(plain(saved.tagIds), [7]);
});

test("cancel and reopen discard the draft and initialize again from the original queued record", () => {
  const h = makeHarness();
  let setVisible;
  function Parent() {
    const [visible, set] = h.React.useState(true);
    setVisible = set;
    return visible
      ? h.React.createElement(h.editor, editorProps({ onClose: () => set(false) }))
      : null;
  }
  h.render(h.React.createElement(Parent));
  findByTestId(h.tree, "offline-edit-title").props.onChangeText("Unsaved title");
  findByTestId(h.tree, "offline-edit-content").props.onChangeText("Unsaved content");
  findByTestId(h.tree, "tag-chip-8").props.onPress();
  h.render(h.React.createElement(Parent));
  findByTestId(h.tree, "offline-edit-cancel").props.onPress();
  h.render(h.React.createElement(Parent));
  assert.equal(findByTestId(h.tree, "offline-edit-title"), undefined);

  setVisible(true);
  h.render(h.React.createElement(Parent));
  assert.equal(findByTestId(h.tree, "offline-edit-title").props.value, "Pierwotny tytuł");
  assert.equal(findByTestId(h.tree, "offline-edit-content").props.value, "Pierwotna treść");
  assert.equal(findByTestId(h.tree, "tag-chip-7").props.accessibilityState.checked, true);
  assert.equal(findByTestId(h.tree, "tag-chip-8").props.accessibilityState.checked, false);
  assert.ok(findByTestId(h.tree, "offline-edit-remove-tag-99"));
});

test("save remains open until durable edit resolves successfully", async () => {
  const h = makeHarness();
  const durableWrite = deferred();
  let closeCount = 0;
  let payload;
  h.render(h.React.createElement(h.editor, editorProps({
    edit: (id, data) => {
      payload = [id, data];
      return durableWrite.promise;
    },
    onClose: () => { closeCount++; },
  })));
  findByTestId(h.tree, "offline-edit-title").props.onChangeText("Corrected title");
  h.render(h.React.createElement(h.editor, editorProps({
    edit: (id, data) => {
      payload = [id, data];
      return durableWrite.promise;
    },
    onClose: () => { closeCount++; },
  })));

  findByTestId(h.tree, "offline-edit-save").props.onPress();
  assert.equal(closeCount, 0);
  h.render(h.React.createElement(h.editor, editorProps({
    edit: (id, data) => {
      payload = [id, data];
      return durableWrite.promise;
    },
    onClose: () => { closeCount++; },
  })));
  assert.equal(findByTestId(h.tree, "offline-edit-title").props.editable, false);
  assert.equal(findByTestId(h.tree, "offline-edit-save").props.disabled, true);
  assert.equal(closeCount, 0);

  durableWrite.resolve();
  await flush();
  assert.equal(closeCount, 1);
  assert.equal(payload[0], "failed-42");
  assert.equal(payload[1].title, "Corrected title");
});

test("failed durable save retains the entire draft and allows a successful retry", async () => {
  const h = makeHarness();
  let attempts = 0;
  const payloads = [];
  let closeCount = 0;
  const props = editorProps({
    edit: async (id, data) => {
      attempts++;
      payloads.push([id, plain(data)]);
      if (attempts === 1) throw h.makeError("local storage unavailable");
    },
    onClose: () => { closeCount++; },
  });
  h.render(h.React.createElement(h.editor, props));
  findByTestId(h.tree, "offline-edit-title").props.onChangeText("Draft title");
  findByTestId(h.tree, "offline-edit-content").props.onChangeText("Draft content");
  findByTestId(h.tree, "tag-chip-8").props.onPress();
  h.render(h.React.createElement(h.editor, props));
  findByTestId(h.tree, "offline-edit-remove-tag-99").props.onPress();
  h.render(h.React.createElement(h.editor, props));

  findByTestId(h.tree, "offline-edit-save").props.onPress();
  await flush();
  h.render(h.React.createElement(h.editor, props));
  assert.equal(closeCount, 0);
  assert.equal(findByTestId(h.tree, "offline-edit-title").props.value, "Draft title");
  assert.equal(findByTestId(h.tree, "offline-edit-content").props.value, "Draft content");
  assert.equal(findByTestId(h.tree, "tag-chip-7").props.accessibilityState.checked, true);
  assert.equal(findByTestId(h.tree, "tag-chip-8").props.accessibilityState.checked, true);
  assert.equal(findByTestId(h.tree, "offline-edit-remove-tag-99"), undefined);
  assert.match(textContent(findByTestId(h.tree, "offline-edit-error")), /local storage unavailable/);
  assert.match(textContent(findByTestId(h.tree, "offline-edit-error")), /Twoje zmiany pozostają w formularzu/);

  findByTestId(h.tree, "offline-edit-save").props.onPress();
  await flush();
  assert.equal(attempts, 2);
  assert.equal(closeCount, 1);
  assert.deepEqual(payloads[0], payloads[1]);
  assert.deepEqual(payloads[1], [
    "failed-42",
    { ...originalRecord.data, title: "Draft title", content: "Draft content", tagIds: [7, 8] },
  ]);
});

test("rapid repeated save presses share one in-flight durable edit", async () => {
  const h = makeHarness();
  const durableWrite = deferred();
  let attempts = 0;
  let closeCount = 0;
  h.render(h.React.createElement(h.editor, editorProps({
    edit: () => {
      attempts++;
      return durableWrite.promise;
    },
    onClose: () => { closeCount++; },
  })));

  const save = findByTestId(h.tree, "offline-edit-save");
  save.props.onPress();
  save.props.onPress();
  save.props.onPress();
  assert.equal(attempts, 1);
  assert.equal(closeCount, 0);
  durableWrite.resolve();
  await flush();
  assert.equal(attempts, 1);
  assert.equal(closeCount, 1);
});

test("home Popraw action opens the editor with the queued record and current tag context", async () => {
  const h = makeHarness();
  const { home, calls } = h.home(originalRecord);
  h.render(h.React.createElement(home));

  findByTestId(h.tree, "offline-record-edit-failed-42").props.onPress();
  h.render(h.React.createElement(home));
  assert.equal(findByTestId(h.tree, "offline-edit-title").props.value, "Pierwotny tytuł");
  assert.equal(findByTestId(h.tree, "offline-edit-content").props.value, "Pierwotna treść");
  assert.equal(findByTestId(h.tree, "tag-chip-7").props.accessibilityState.checked, true);
  assert.ok(findByTestId(h.tree, "offline-edit-remove-tag-99"));

  findByTestId(h.tree, "offline-edit-save").props.onPress();
  await flush();
  assert.equal(calls.edits.length, 1);
  assert.equal(calls.edits[0][0], "failed-42");
  assert.deepEqual(plain(calls.edits[0][1]), {
    ...originalRecord.data,
    content: "Pierwotna treść",
    tagIds: [7, 99],
  });
});