import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const module = { exports: {} };
const source = fs.readFileSync(new URL("../lib/offline-queue.ts", import.meta.url), "utf8");
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: module.exports, module, Error, Set, WeakMap, Map, Promise });
const { OfflineQueue, QueueStorageError } = module.exports;
const record = (id) => ({ id, data: { title: id, content: "", source: "mobile", tagIds: [1] },
  createdAt: new Date().toISOString(), status: "pending" });
function storage() {
  const data = new Map();
  return { data, fail: false, async getItem(key) { return data.get(key) ?? null; },
    async setItem(key, value) { if (this.fail) throw new Error("disk full"); data.set(key, value); } };
}
const queue = async (store, key = "account-a") => {
  const q = new OfflineQueue(store, key, () => {});
  await q.load(); return q;
};

test("offline enqueue survives restart and isolates accounts", async () => {
  const s = storage(); const q = await queue(s);
  await q.enqueue(record("a"));
  assert.equal((await queue(s)).items[0].id, "a");
  assert.equal((await queue(s, "account-b")).items.length, 0);
});
test("concurrent local writes cannot lose records", async () => {
  const s = storage(); const q = await queue(s);
  await Promise.all(["a", "b", "c"].map((id) => q.enqueue(record(id))));
  assert.equal((await queue(s)).items.length, 3);
});
test("network failure retains queue; reconnect submits automatically with same key", async () => {
  const q = await queue(storage()); await q.enqueue(record("a"));
  await assert.rejects(q.sync(async () => { throw new TypeError("offline"); }, () => true));
  assert.equal(q.items.length, 1);
  const sent = [];
  await q.sync(async (item) => { sent.push(item.id); }, () => true);
  assert.deepEqual(sent, ["a"]); assert.equal(q.items.length, 0);
});
test("single-flight prevents parallel duplicate requests and includes new enqueues", async () => {
  const q = await queue(storage()); await q.enqueue(record("a"));
  let release; const gate = new Promise((r) => { release = r; });
  const sent = [];
  const send = async (item) => { sent.push(item.id); if (item.id === "a") await gate; };
  const first = q.sync(send, () => true); const second = q.sync(send, () => true);
  await q.enqueue(record("b")); release();
  await Promise.all([first, second]); assert.deepEqual(sent, ["a", "b"]);
});
test("server conflict stays visible and does not block other records", async () => {
  const q = await queue(storage());
  await q.enqueue(record("a")); await q.enqueue(record("b"));
  await q.sync(async (item) => { if (item.id === "a") throw { status: 409 }; }, () => true);
  assert.equal(q.items.length, 1); assert.equal(q.items[0].status, "error");
  assert.match(q.items[0].error, /Konflikt/);
  await q.retry("a"); await q.sync(async () => {}, () => true);
  assert.equal(q.items.length, 0);
});
test("401 and 429 do not discard data or become permanent failures", async () => {
  for (const status of [401, 429, 500]) {
    const q = await queue(storage()); await q.enqueue(record("a"));
    await assert.rejects(q.sync(async () => { throw { status }; }, () => true));
    assert.equal(q.items[0].status, "pending");
  }
});
test("persist failure does not claim successful enqueue", async () => {
  const s = storage(); const q = await queue(s); s.fail = true;
  await assert.rejects(q.enqueue(record("a")), QueueStorageError);
  assert.equal(q.items.length, 0);
  s.fail = false; await q.enqueue(record("b")); assert.equal(q.items.length, 1);
});
test("acknowledgement write failure retains same retry key across restart", async () => {
  const s = storage(); const q = await queue(s); await q.enqueue(record("a"));
  await assert.rejects(q.sync(async () => { s.fail = true; }, () => true), QueueStorageError);
  s.fail = false; const restarted = await queue(s);
  assert.equal(restarted.items[0].id, "a");
  await restarted.sync(async () => {}, () => true); assert.equal(restarted.items.length, 0);
});
test("account switch stops remaining uploads", async () => {
  const q = await queue(storage()); await q.enqueue(record("a")); await q.enqueue(record("b"));
  let active = true;
  await q.sync(async () => { active = false; }, () => active);
  assert.equal(q.items.length, 2); assert.equal(q.items[0].id, "a");
});
test("corrupt storage fails closed rather than overwriting records", async () => {
  const s = storage(); s.data.set("account-a", "not-json");
  const q = new OfflineQueue(s, "account-a", () => {});
  await assert.rejects(q.load()); await assert.rejects(q.enqueue(record("a")));
  assert.equal(s.data.get("account-a"), "not-json");
});

for (const outcome of ["success", "permanent-error"]) {
  test(`A → signed-out/B → A keeps new records when old upload ends with ${outcome}`, async () => {
    const s = storage(); const old = await queue(s);
    await old.enqueue(record("old"));
    let active = true;
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    let started;
    const uploadStarted = new Promise((resolve) => { started = resolve; });
    const upload = old.sync(async () => {
      started(); await delayed;
      if (outcome === "permanent-error") throw { status: 400 };
    }, () => active);
    await uploadStarted;
    active = false;
    await queue(s, "account-b");
    const remounted = await queue(s);
    await remounted.enqueue(record("new"));
    release(); await upload;
    const persisted = await queue(s);
    assert.deepEqual(Array.from(persisted.items, (item) => item.id), ["old", "new"]);
    assert.equal(persisted.items[0].status, "pending");
    const submitted = [];
    await persisted.sync(async (item) => submitted.push(item.id), () => true);
    assert.deepEqual(submitted, ["old", "new"]);
  });
}

test("different instances serialize writes using the latest persisted account data", async () => {
  const s = storage();
  const old = await queue(s); const remounted = await queue(s);
  await Promise.all([old.enqueue(record("a")), remounted.enqueue(record("b"))]);
  await old.retry("a");
  assert.deepEqual(Array.from((await queue(s)).items, (item) => item.id), ["a", "b"]);
});