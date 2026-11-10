import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const providerSource = fs.readFileSync(path.join(root, "lib/OfflineRecordsProvider.tsx"), "utf8");
const queueSource = fs.readFileSync(path.join(root, "lib/offline-queue.ts"), "utf8");
const compile = (source) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;

const record = (id) => ({
  id,
  data: { title: `Title ${id}`, content: `Content ${id}`, source: "mobile", tagIds: [] },
  createdAt: "2025-01-01T00:00:00.000Z",
  status: "pending",
});

function providerHarness(options = {}) {
  let auth = {
    isLoaded: true,
    isSignedIn: true,
    userId: options.userId ?? "user-a",
    getToken: options.getToken ?? (async () => `token-${auth.userId}`),
  };
  const values = new Map(Object.entries(options.initialStorage ?? {}));
  const storageCalls = { gets: [], sets: [] };
  const storage = {
    async getItem(key) {
      storageCalls.gets.push(key);
      if (options.failGet?.(key)) throw new Error("read failed");
      return values.get(key) ?? null;
    },
    async setItem(key, value) {
      storageCalls.sets.push([key, value]);
      if (options.failSet?.(key)) throw new Error("write failed");
      values.set(key, value);
    },
  };

  const calls = {
    creates: [],
    health: 0,
    invalidations: [],
    tagsQueries: [],
    tagsRefetches: 0,
  };
  let healthHandler = options.healthCheck ?? (async () => {});
  let createHandler = options.createRecord ?? (async () => {});
  let refetchTags = options.refetchTags ?? (async () => {});
  let tagsQueryState = {
    data: options.tags,
    isError: options.tagsError ?? false,
    isFetching: options.tagsLoading ?? false,
  };
  const intervals = new Map();
  const appStateListeners = new Set();
  let nextTimer = 1;
  let uuid = 0;

  const React = {
    __esModule: true,
    createElement(type, props, ...children) {
      const nextProps = { ...(props ?? {}) };
      if (children.length === 1) nextProps.children = children[0];
      else if (children.length > 1) nextProps.children = children;
      return { type, props: nextProps };
    },
    createContext(defaultValue) {
      const context = { defaultValue };
      context.Provider = { providerFor: context };
      return context;
    },
    useState(initial) {
      const frame = currentFrame;
      const index = frame.cursor++;
      if (!(index in frame.instance.slots)) {
        frame.instance.slots[index] = typeof initial === "function" ? initial() : initial;
      }
      return [frame.instance.slots[index], (next) => {
        frame.instance.slots[index] = typeof next === "function"
          ? next(frame.instance.slots[index]) : next;
      }];
    },
    useRef(initial) {
      const frame = currentFrame;
      const index = frame.cursor++;
      if (!(index in frame.instance.slots)) frame.instance.slots[index] = { current: initial };
      return frame.instance.slots[index];
    },
    useMemo(fn, deps) {
      const frame = currentFrame;
      const index = frame.cursor++;
      const previous = frame.instance.slots[index];
      if (!previous || !sameDeps(previous.deps, deps)) {
        frame.instance.slots[index] = { value: fn(), deps };
      }
      return frame.instance.slots[index].value;
    },
    useCallback(fn, deps) { return React.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const frame = currentFrame;
      const index = frame.cursor++;
      const previous = frame.instance.effects.get(index);
      if (!previous || !sameDeps(previous.deps, deps)) {
        pendingEffects.push({ instance: frame.instance, index, fn, deps });
      }
    },
    useContext(context) {
      return currentFrame.contexts.has(context)
        ? currentFrame.contexts.get(context) : context.defaultValue;
    },
  };
  React.default = React;

  const client = {
    async invalidateQueries(options) { calls.invalidations.push(options.queryKey); },
  };
  const mocks = {
    "./WorkspaceProvider": { useWorkspace: () => ({ workspaceId: options.workspaceId ?? 1, canWrite: options.canWrite ?? true }) },
    react: React,
    "@react-native-async-storage/async-storage": storage,
    "@clerk/expo": { useAuth: () => auth },
    "@tanstack/react-query": { useQueryClient: () => client },
    "expo-crypto": { randomUUID: () => `generated-${++uuid}` },
    "react-native": {
      AppState: {
        currentState: "active",
        addEventListener(event, callback) {
          appStateListeners.add(callback);
          return { remove: () => appStateListeners.delete(callback) };
        },
      },
    },
    "@workspace/api-client-react": {
      createRecord: async (data, request) => {
        calls.creates.push({ data, request });
        return createHandler(data, request, calls.creates.length);
      },
      healthCheck: async (request) => {
        calls.health++;
        return healthHandler(request, calls.health);
      },
      getListRecordsQueryKey: () => ["/api/records"],
      getListNotificationsQueryKey: () => ["/api/notifications"],
      useListTags: (query) => {
        calls.tagsQueries.push(query);
        return {
          ...tagsQueryState,
          async refetch() {
            calls.tagsRefetches++;
            return refetchTags();
          },
        };
      },
    },
  };

  let currentFrame;
  let pendingEffects = [];
  const instances = new Map();
  let currentValues;
  let renderedInstances;

  function componentNode(type, props, pathName, contexts) {
    const key = `${pathName}:${type.name}:${props.key ?? ""}`;
    let instance = instances.get(key);
    if (!instance) {
      instance = { slots: [], effects: new Map(), key };
      instances.set(key, instance);
    }
    renderedInstances.add(key);
    const previousFrame = currentFrame;
    currentFrame = { instance, cursor: 0, contexts };
    let child;
    try { child = type(props); }
    finally { currentFrame = previousFrame; }
    return renderNode(child, `${pathName}.child`, contexts);
  }

  function renderNode(node, pathName, contexts) {
    if (node == null || typeof node === "boolean") return;
    if (Array.isArray(node)) {
      node.forEach((child, index) => renderNode(child, `${pathName}.${index}`, contexts));
      return;
    }
    if (typeof node !== "object") return;
    if (node.type?.providerFor) {
      const nextContexts = new Map(contexts);
      nextContexts.set(node.type.providerFor, node.props.value);
      renderNode(node.props.children, `${pathName}.provider`, nextContexts);
      return;
    }
    if (typeof node.type === "function") {
      componentNode(node.type, node.props ?? {}, pathName, contexts);
      return;
    }
    renderNode(node.props?.children, `${pathName}.children`, contexts);
  }

  const queueModule = { exports: {} };
  const context = vm.createContext({
    module: queueModule,
    exports: queueModule.exports,
    require: (name) => {
      assert.equal(name, "react", `Unexpected queue dependency ${name}`);
      return mocks.react;
    },
    setTimeout: () => nextTimer++,
    clearTimeout: () => {},
    AbortController,
  });
  vm.runInContext(compile(queueSource), context, { filename: "offline-queue.ts" });
  const queueExports = queueModule.exports;

  const providerModule = { exports: {} };
  context.module = providerModule;
  context.exports = providerModule.exports;
  context.require = (name) => {
    if (name === "./offline-queue") return queueExports;
    assert.ok(name in mocks, `Unexpected provider dependency ${name}`);
    return mocks[name];
  };
  context.setInterval = (callback) => {
    const id = nextTimer++;
    intervals.set(id, callback);
    return id;
  };
  context.clearInterval = (id) => intervals.delete(id);
  vm.runInContext(compile(providerSource), context, { filename: "OfflineRecordsProvider.tsx" });

  function render() {
    pendingEffects = [];
    renderedInstances = new Set();
    const consumer = React.createElement(function Consumer() {
      currentValues = providerModule.exports.useOfflineRecords();
      return null;
    }, {});
    componentNode(providerModule.exports.OfflineRecordsProvider, { children: consumer }, "root", new Map());

    for (const [key, instance] of instances) {
      if (!renderedInstances.has(key)) {
        for (const effect of instance.effects.values()) effect.cleanup?.();
        instances.delete(key);
      }
    }
    for (const pending of pendingEffects) {
      const previous = pending.instance.effects.get(pending.index);
      previous?.cleanup?.();
      const cleanup = pending.fn();
      pending.instance.effects.set(pending.index, {
        deps: pending.deps,
        cleanup: typeof cleanup === "function" ? cleanup : undefined,
      });
    }
    return currentValues;
  }

  async function flush() {
    for (let i = 0; i < 400; i++) await Promise.resolve();
  }

  return {
    calls,
    storage: values,
    storageCalls,
    get value() { return currentValues; },
    async mount() { render(); await flush(); render(); },
    render,
    flush,
    async setUser(userId) {
      auth = { ...auth, userId, isLoaded: true, isSignedIn: true };
      render();
      await flush();
      render();
    },
    async setWorkspace(workspaceId, canWrite = true) {
      options.workspaceId = workspaceId;
      options.canWrite = canWrite;
      render(); await flush(); render();
    },
    setCreateHandler(handler) { createHandler = handler; },
    setHealthHandler(handler) { healthHandler = handler; },
    setTagsQueryState(next) { tagsQueryState = { ...tagsQueryState, ...next }; },
    setTagsRefetchHandler(handler) { refetchTags = handler; },
    async foreground(state = "active") {
      for (const listener of [...appStateListeners]) listener(state);
      await flush();
      render();
    },
    async tick() {
      for (const callback of [...intervals.values()]) callback();
      await flush();
      render();
    },
    contextGuard() {
      const previousFrame = currentFrame;
      currentFrame = { instance: { slots: [], effects: new Map() }, cursor: 0, contexts: new Map() };
      try { return providerModule.exports.useOfflineRecords(); }
      finally { currentFrame = previousFrame; }
    },
    offlineError() { return vm.runInContext("new TypeError('offline')", context); },
  };
}

function sameDeps(a, b) {
  return a === undefined || b === undefined
    ? a === b
    : a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("workspace switch partitions tags and uploads and revocation retains pending drafts", async () => {
  const h = providerHarness({ initialStorage: {
    "offline-records:v1:user-a": JSON.stringify([record("default-draft")]),
    "offline-records:v2:user-a:2": JSON.stringify([record("second-draft")]),
    "offline-tags:v2:user-a:2": JSON.stringify([{ id: 20, name: "Second space", color: "#123456" }]),
  } });
  await h.mount();
  assert.equal(h.calls.creates[0].request.headers["X-Workspace-Id"], "1");
  await h.setWorkspace(2);
  assert.equal(h.calls.creates[1].request.headers["X-Workspace-Id"], "2");
  assert.equal(h.calls.creates[1].request.headers["Idempotency-Key"], "second-draft");
  assert.equal(h.storage.get("offline-records:v2:user-a:2"), "[]");
  assert.equal(h.storage.get("offline-records:v1:user-a"), "[]");
  await h.setWorkspace(2, false);
  await h.value.enqueue({ title: "Local draft after revocation", content: "kept", tagIds: [], source: "mobile" });
  await h.flush(); h.render();
  assert.equal(h.calls.creates.length, 2, "revoked membership must not upload");
  assert.ok(h.storage.get("offline-records:v2:user-a:2").includes("Local draft after revocation"));
  await h.setWorkspace(1);
  assert.equal(h.value.items.length, 0, "second workspace drafts must stay hidden in the default space");
  await h.setWorkspace(2, false);
  assert.equal(h.value.items.length, 1, "revoked draft must survive switching away and back");
});

test("403 pauses the remaining workspace uploads without deleting or re-keying the draft", async () => {
  const h = providerHarness({
    initialStorage: { "offline-records:v2:user-a:2": JSON.stringify([record("first"), record("second")]) },
    workspaceId: 2,
    createRecord: async () => { throw { status: 403 }; },
  });
  await h.mount();
  assert.equal(h.calls.creates.length, 1);
  assert.equal(h.value.items.length, 2);
  assert.equal(h.value.items[0].id, "first");
  assert.ok(h.value.syncError.includes("wstrzymano"));
});

test("timer retries after offline startup with account auth, stable idempotency, and cache invalidation", async () => {
  const stored = JSON.stringify([record("stable-record-id")]);
  const h = providerHarness({
    initialStorage: { "offline-records:v1:user-a": stored },
    healthCheck: async (_request, attempt) => {
      if (attempt === 1) throw new Error("offline");
    },
  });
  h.setCreateHandler(async () => {
    if (h.calls.creates.length === 1) throw h.offlineError();
  });

  await h.mount();
  assert.equal(h.value.isOnline, false);
  assert.equal(h.calls.creates.length, 1);
  assert.equal(h.value.items.length, 1);

  await h.tick();
  assert.equal(h.calls.health, 2);
  assert.equal(h.calls.creates.length, 2);
  const requests = h.calls.creates.map(({ request }) => request);
  assert.deepEqual(requests.map(({ headers }) => headers.Authorization), [
    "Bearer token-user-a", "Bearer token-user-a",
  ]);
  assert.deepEqual(requests.map(({ headers }) => headers["Idempotency-Key"]), [
    "stable-record-id", "stable-record-id",
  ]);
  assert.equal(h.value.items.length, 0);
  assert.ok(h.calls.invalidations.some((key) => key[0] === "/api/records"));
  assert.ok(h.calls.invalidations.some((key) => key[0] === "/api/notifications"));
  assert.ok(h.calls.invalidations.some((key) => key[0] === "/api/tags" && key[1] === "user-a"));
});

test("account changes use that account's queue and token", async () => {
  const h = providerHarness({
    initialStorage: {
      "offline-records:v1:user-a": JSON.stringify([record("a-record")]),
      "offline-records:v1:user-b": JSON.stringify([record("b-record")]),
    },
  });
  await h.mount();
  assert.equal(JSON.stringify(h.calls.creates.map(({ request }) => request.headers)), JSON.stringify([{
    Authorization: "Bearer token-user-a",
    "Idempotency-Key": "a-record",
    "X-Workspace-Id": "1",
  }]));

  await h.setUser("user-b");
  assert.equal(h.calls.creates.length, 2);
  assert.equal(JSON.stringify(h.calls.creates[1].request.headers), JSON.stringify({
    Authorization: "Bearer token-user-b",
    "Idempotency-Key": "b-record",
    "X-Workspace-Id": "1",
  }));
  assert.equal(h.storage.get("offline-records:v1:user-a"), "[]");
  assert.equal(h.storage.get("offline-records:v1:user-b"), "[]");
});

test("tag query errors expose cached tags and retry refetches without affecting record readiness", async () => {
  const cachedTags = [{ id: 4, name: "Cached", color: "#123456" }];
  const freshTags = [...cachedTags, { id: 5, name: "Recovered", color: "#654321" }];
  let h;
  let finishRefetch;
  h = providerHarness({
    initialStorage: {
      "offline-tags:v1:user-a": JSON.stringify(cachedTags),
    },
    tagsError: true,
    refetchTags: () => new Promise((resolve) => {
      finishRefetch = () => {
        h.setTagsQueryState({ data: freshTags, isError: false, isFetching: false });
        resolve();
      };
    }),
  });

  await h.mount();
  assert.equal(h.value.tagsError, true);
  assert.equal(h.value.tagsLoading, false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.value.tags)), cachedTags);
  assert.equal(h.value.ready, true);

  const retry = h.value.retryTags();
  h.setTagsQueryState({ isFetching: true });
  h.render();
  assert.equal(h.value.tagsLoading, true);
  assert.equal(h.value.tagsError, true);
  assert.equal(h.calls.tagsRefetches, 1);
  finishRefetch();
  await retry;
  h.render();
  assert.equal(h.value.tagsError, false);
  assert.equal(h.value.tagsLoading, false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.value.tags)), freshTags);
  assert.ok(h.storageCalls.sets.some(([key, value]) =>
    key === "offline-tags:v1:user-a" && JSON.parse(value).length === 2
  ));
});

test("unmounting an account stops the remaining queue work", async () => {
  const firstSend = deferred();
  const h = providerHarness({
    initialStorage: {
      "offline-records:v1:user-a": JSON.stringify([record("first"), record("second")]),
    },
    healthCheck: async () => { throw new Error("offline"); },
    createRecord: () => firstSend.promise,
  });

  await h.mount();
  assert.equal(h.calls.creates.length, 1);
  await h.setUser("user-b");
  firstSend.resolve();
  await h.flush();

  assert.equal(h.calls.creates.length, 1);
  // The inactive provider must not acknowledge even a successful response.
  // Returning to this account replays "first" with the original key safely.
  const remaining = JSON.parse(h.storage.get("offline-records:v1:user-a"));
  assert.deepEqual(remaining.map(({ id, data, createdAt, status }) => ({ id, data, createdAt, status })),
    [record("first"), record("second")]);
  assert.equal(remaining[0].requestInFlight, true);
  assert.equal(h.calls.invalidations.length, 0);
});

test("storage read and write failures are surfaced without losing queued data", async () => {
  const readFailure = providerHarness({
    failGet: (key) => key === "offline-records:v1:user-a",
  });
  await readFailure.mount();
  assert.match(readFailure.value.storageError, /Nie można odczytać pamięci lokalnej/);
  assert.equal(readFailure.value.ready, false);
  assert.equal(readFailure.storage.get("offline-records:v1:user-a"), undefined);

  let rejectWrites = false;
  const writeFailure = providerHarness({
    healthCheck: async () => { throw new Error("offline"); },
    failSet: (key) => rejectWrites && key === "offline-records:v1:user-a",
  });
  await writeFailure.mount();
  rejectWrites = true;
  let enqueueError;
  try {
    await writeFailure.value.enqueue({
      title: "Keep locally",
      content: "Must not be lost",
      source: "mobile",
      tagIds: [],
    });
  } catch (error) {
    enqueueError = error;
  }
  writeFailure.render();
  assert.ok(enqueueError);
  assert.match(enqueueError.message, /Nie można zapisać pamięci lokalnej/);
  assert.equal(writeFailure.value.items.length, 0);
});

test("provider edit saves locally without uploading until explicit retry", async () => {
  const failed = {
    ...record("failed"),
    status: "error",
    error: "Serwer odrzucił rekord.",
    editSafe: true,
    attemptCount: 1,
  };
  const h = providerHarness({
    initialStorage: { "offline-records:v1:user-a": JSON.stringify([failed]) },
    healthCheck: async () => { throw new Error("offline"); },
  });
  await h.mount();
  assert.equal(h.calls.creates.length, 0);

  const editedData = {
    title: "Corrected title",
    content: "  Preserve this content exactly\n",
    source: "mobile",
    tagIds: [],
  };
  await h.value.edit("failed", editedData);
  await h.flush();
  h.render();
  assert.equal(h.calls.creates.length, 0, "edit/save must not start a network request");
  assert.deepEqual(JSON.parse(JSON.stringify(h.value.items[0].data)), editedData);
  assert.equal(h.value.items[0].id, "generated-1");
  assert.equal(h.value.items[0].status, "error");
  const persisted = JSON.parse(h.storage.get("offline-records:v1:user-a"));
  assert.equal(persisted[0].id, "generated-1");
  assert.equal(persisted[0].status, "error");

  await h.value.retry("generated-1");
  await h.flush();
  h.render();
  assert.equal(h.calls.creates.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.creates[0].data)), editedData);
  assert.equal(h.calls.creates[0].request.headers["Idempotency-Key"], "generated-1");
  assert.equal(h.value.items.length, 0);
});

test("provider edit surfaces storage errors, recovers on save, and hook guards missing context", async () => {
  let rejectWrites = false;
  const failed = {
    ...record("failed"),
    status: "error",
    error: "Serwer odrzucił rekord.",
    editSafe: true,
    attemptCount: 1,
  };
  const h = providerHarness({
    initialStorage: { "offline-records:v1:user-a": JSON.stringify([failed]) },
    healthCheck: async () => { throw new Error("offline"); },
    failSet: (key) => rejectWrites && key === "offline-records:v1:user-a",
  });
  await h.mount();

  rejectWrites = true;
  await assert.rejects(h.value.edit("failed", {
    title: "Will retry",
    content: "original",
    source: "mobile",
    tagIds: [],
  }), /Nie można zapisać pamięci lokalnej/);
  h.render();
  assert.match(h.value.storageError, /Nie można zapisać pamięci lokalnej/);
  assert.equal(JSON.parse(h.storage.get("offline-records:v1:user-a"))[0].id, "failed");

  rejectWrites = false;
  await h.value.edit("failed", {
    title: "Saved",
    content: "original",
    source: "mobile",
    tagIds: [],
  });
  h.render();
  assert.equal(h.value.storageError, null);
  assert.equal(h.value.items[0].id, "generated-2");
  assert.throws(() => h.contextGuard(), /OfflineRecordsProvider is missing/);
});