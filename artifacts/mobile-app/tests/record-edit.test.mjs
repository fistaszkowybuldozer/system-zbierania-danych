import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const helperSource = fs.readFileSync(path.join(root, "lib/record-edit.ts"), "utf8");
const detailsSource = fs.readFileSync(
  path.join(root, "app/records/[id].tsx"),
  "utf8",
);
const apiRouteSource = fs.readFileSync(
  path.resolve(root, "../api-server/src/routes/records.ts"),
  "utf8",
);
const editorSource = fs.readFileSync(
  path.join(root, "components/RecordEditModal.tsx"),
  "utf8",
);
const compiled = ts.transpileModule(helperSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const helperModule = { exports: {} };
vm.runInNewContext(compiled, {
  module: helperModule,
  exports: helperModule.exports,
  require: () => ({}),
});
const { canEditRecords, getRecordVersionConflict } = helperModule.exports;

function createEditorHarness({ mutateAsync, record = baseRecord }) {
  const slots = [];
  let cursor = 0;
  const calls = { mutations: [], invalidations: [], updates: [], closed: 0 };
  const queryClient = {
    setQueryData: (...args) => calls.updates.push(args),
    invalidateQueries: async (query) => calls.invalidations.push(query),
  };
  const React = {
    __esModule: true,
    Fragment: "Fragment",
    createElement(type, props, ...children) {
      const nextProps = { ...(props ?? {}) };
      if (children.length === 1) nextProps.children = children[0];
      else if (children.length > 1) nextProps.children = children;
      return { type, props: nextProps };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => {
        slots[index] = typeof next === "function" ? next(slots[index]) : next;
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
  };
  React.default = React;
  const rn = {
    ActivityIndicator: "ActivityIndicator",
    Modal: "Modal",
    StyleSheet: { create: (styles) => styles },
    Text: "Text",
    TextInput: "TextInput",
    TouchableOpacity: "TouchableOpacity",
    View: "View",
  };
  const editorCompiled = ts.transpileModule(editorSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const editorModule = { exports: {} };
  const dependencies = {
    "@/components/ObjectForm": { ObjectForm: "ObjectForm" },
    "@workspace/api-client-react/forms": { validateValues: () => {} },
    "@expo/vector-icons": { Feather: "Feather" },
    "@workspace/api-client-react": {
      getGetRecordHistoryQueryKey: (id) => ["/history", id],
      getGetRecordQueryKey: (id) => ["/record", id],
      getListRecordsQueryKey: () => ["/records"],
      useListTags: () => ({
        data: [{ id: 3, name: "Faktura", color: "#123456" }],
        isLoading: false,
        isError: false,
        isFetching: false,
        refetch: async () => {},
      }),
      useUpdateRecord: () => ({
        isPending: false,
        mutateAsync: async (args) => {
          calls.mutations.push(args);
          return mutateAsync(args);
        },
      }),
    },
    "@tanstack/react-query": { useQueryClient: () => queryClient },
    "@/components/KeyboardAwareScrollViewCompat": {
      KeyboardAwareScrollViewCompat: "KeyboardAwareScrollViewCompat",
    },
    "@/components/TagPicker": { TagPicker: "TagPicker" },
    "@/components/RecordLocationInput": { RecordLocationInput: "RecordLocationInput" },
    "@/components/WorkFieldsEditor": { WorkFieldsEditor: "WorkFieldsEditor" },
    "@/lib/record-edit": { getRecordVersionConflict },
    "@/lib/useWorkspaceDraft": { useWorkspaceDraft: (_key, initial) => {
      const [draft, setDraft] = React.useState(initial);
      return { draft, setDraft, ready: true, error: null, clear: async () => {} };
    } },
    "@/hooks/useColors": {
      useColors: () => ({
        background: "#fff",
        border: "#ddd",
        card: "#fafafa",
        destructive: "#b00",
        mutedForeground: "#666",
        primary: "#06f",
        primaryForeground: "#fff",
        text: "#111",
        radius: 8,
      }),
    },
    "react-native-safe-area-context": {
      useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
    },
  };
  vm.runInNewContext(editorCompiled, {
    React,
    module: editorModule,
    exports: editorModule.exports,
    require: (name) => {
      if (name === "react") return React;
      if (name === "react-native") return rn;
      if (name in dependencies) return dependencies[name];
      assert.fail(`Unexpected editor dependency ${name}`);
    },
  });
  const editor = editorModule.exports.RecordEditModal;
  const props = { record, onClose: () => { calls.closed += 1; } };
  return {
    calls,
    render() {
      cursor = 0;
      return editor(props);
    },
  };
}

const baseRecord = {
  id: 42,
  title: "Początkowy tytuł",
  content: "Początkowa treść",
  source: "mobile",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 4,
  tags: [{ id: 3, name: "Faktura", color: "#123456" }],
  hasSourceDocument: false,
};

function findByTestID(node, testID) {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestID(child, testID);
      if (found) return found;
    }
    return undefined;
  }
  if (node.props?.testID === testID) return node;
  return findByTestID(node.props?.children, testID);
}

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));

test("only administrator and operator roles can start record editing", () => {
  assert.equal(canEditRecords("administrator"), true);
  assert.equal(canEditRecords("operator"), true);
  assert.equal(canEditRecords("viewer"), false);
  assert.equal(canEditRecords(undefined), false);
  assert.match(detailsSource, /currentUserQuery\.data\?\.role/);
  assert.match(detailsSource, /canEdit && \(/);
  assert.match(apiRouteSource, /router\.put\([\s\S]*?requireRole\(\["administrator", "operator"\]\)/);
});

test("version conflicts expose the latest record only for the expected API error", () => {
  const current = {
    id: 42,
    title: "Aktualny tytuł",
    content: "Aktualna treść",
    version: 8,
    tags: [],
  };
  assert.deepEqual(
    JSON.parse(JSON.stringify(getRecordVersionConflict({
      status: 409,
      data: { code: "record_version_conflict", current },
    }))),
    current,
  );
  assert.equal(getRecordVersionConflict({ status: 403, data: { current } }), null);
  assert.equal(getRecordVersionConflict({ status: 409, data: { current } }), null);
  assert.equal(getRecordVersionConflict(null), null);
});

test("the mobile editor saves versioned drafts and offers both conflict decisions", () => {
  assert.match(editorSource, /expectedVersion: version/);
  assert.match(editorSource, /tagIds: selectedTagIds/);
  assert.match(editorSource, /getListRecordsQueryKey\(\)/);
  assert.match(editorSource, /getGetRecordHistoryQueryKey\(record\.id\)/);
  assert.match(editorSource, /setQueryData\(getGetRecordQueryKey\(record\.id\), updated\)/);
  assert.match(editorSource, /record-edit-load-latest/);
  assert.match(editorSource, /record-edit-reapply-draft/);
  assert.match(editorSource, /Formularz zachował wpisane dane/);
  assert.match(editorSource, /setTitle\(conflictRecord\.title\)/);
  assert.match(editorSource, /save\(latestVersion\)/);
});

test("save retry keeps the user's edited fields and selected tags until success", async () => {
  let attempts = 0;
  const savedRecord = { ...baseRecord, title: "Poprawiony tytuł", version: 5 };
  const harness = createEditorHarness({
    mutateAsync: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary network error");
      return savedRecord;
    },
  });
  let tree = harness.render();
  findByTestID(tree, "record-edit-title").props.onChangeText("  Poprawiony tytuł  ");
  findByTestID(tree, "record-edit-content").props.onChangeText("Poprawiona treść");
  findByTestID(tree, "record-edit-location").props.onChange("Archiwum A");
  tree = harness.render();
  findByTestID(tree, "record-edit-save").props.onPress();
  await flushAsync();

  tree = harness.render();
  assert.equal(findByTestID(tree, "record-edit-title").props.value, "  Poprawiony tytuł  ");
  assert.equal(findByTestID(tree, "record-edit-content").props.value, "Poprawiona treść");
  assert.ok(findByTestID(tree, "record-edit-error"));
  assert.equal(harness.calls.closed, 0);

  findByTestID(tree, "record-edit-save").props.onPress();
  await flushAsync();

  assert.equal(harness.calls.mutations.length, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.calls.mutations[0].data)),
    {
      expectedVersion: 4,
      title: "Poprawiony tytuł",
      content: "Poprawiona treść",
      location: "Archiwum A",
      tagIds: [3],
      assigneeId: null,
      dueAt: null,
      dueTimezone: null,
      priority: null,
    },
  );
  assert.equal(harness.calls.closed, 1);
  assert.deepEqual(harness.calls.updates[0], [["/record", 42], savedRecord]);
  assert.equal(harness.calls.invalidations.length, 2);
});

test("conflict shows the current record and can reload it or reapply the retained draft", async () => {
  const current = {
    ...baseRecord,
    title: "Najnowszy tytuł",
    content: "Najnowsza treść",
    location: "Półka B",
    version: 9,
    tags: [],
  };
  const harness = createEditorHarness({
    mutateAsync: async (args) => {
      if (args.data.expectedVersion === 4) {
        throw {
          status: 409,
          data: { code: "record_version_conflict", current },
        };
      }
      return { ...current, title: args.data.title, version: 10 };
    },
  });
  let tree = harness.render();
  findByTestID(tree, "record-edit-title").props.onChangeText("Mój szkic");
  findByTestID(tree, "record-edit-location").props.onChange("USB/folder");
  tree = harness.render();
  findByTestID(tree, "record-edit-save").props.onPress();
  await flushAsync();
  tree = harness.render();

  assert.ok(findByTestID(tree, "record-edit-conflict"));
  findByTestID(tree, "record-edit-reapply-draft").props.onPress();
  await flushAsync();

  assert.deepEqual(
    harness.calls.mutations.map(({ data }) => data.expectedVersion),
    [4, 9],
  );
  assert.equal(harness.calls.mutations[1].data.title, "Mój szkic");
  assert.equal(harness.calls.mutations[1].data.location, "USB/folder");
  assert.equal(harness.calls.closed, 1);

  const reloadHarness = createEditorHarness({
    mutateAsync: async () => {
      throw {
        status: 409,
        data: { code: "record_version_conflict", current },
      };
    },
  });
  tree = reloadHarness.render();
  findByTestID(tree, "record-edit-save").props.onPress();
  await flushAsync();
  tree = reloadHarness.render();
  findByTestID(tree, "record-edit-load-latest").props.onPress();
  tree = reloadHarness.render();
  assert.equal(findByTestID(tree, "record-edit-title").props.value, "Najnowszy tytuł");
  assert.equal(findByTestID(tree, "record-edit-content").props.value, "Najnowsza treść");
  assert.equal(findByTestID(tree, "record-edit-location").props.value, "Półka B");
  assert.equal(findByTestID(tree, "record-edit-conflict"), undefined);
});
