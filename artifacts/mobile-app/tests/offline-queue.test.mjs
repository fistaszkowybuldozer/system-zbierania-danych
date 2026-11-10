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

test("typed values and pinned version survive queue reload, uncertain retries and safe edits", async () => {
  const s = storage(); const q = await queue(s);
  const data = { ...record("typed").data, typedObject: { typeId: 2, schemaVersion: 3, values: { count: 0, text: "<script>x</script>", choices: ["a", "b"] } } };
  await q.enqueue({ ...record("typed"), data });
  data.typedObject.values.count = 100;
  const restored = await queue(s);
  assert.equal(restored.items[0].data.typedObject.values.count, 0);
  await assert.rejects(restored.sync(async () => { throw new TypeError("lost response"); }, () => true));
  const restarted = await queue(s);
  let sent;
  await restarted.sync(async (item) => { sent = item; }, () => true);
  assert.equal(sent.id, "typed");
  assert.equal(sent.data.typedObject.schemaVersion, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.data.typedObject.values)), { count: 0, text: "<script>x</script>", choices: ["a", "b"] });
  await q.enqueue({ ...record("editable"), data });
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  await q.edit("editable", { ...data, typedObject: { ...data.typedObject, values: { count: 5 } } }, "changed-fields");
  assert.equal(q.items[0].id, "changed-fields");
  assert.equal(q.items[0].data.typedObject.values.count, 5);
  assert.throws(() => q.enqueue({ ...record("invalid-type"), data: { ...data, typedObject: { ...data.typedObject, schemaVersion: 0 } } }));
});

test("offline enqueue survives restart and isolates accounts", async () => {
  const s = storage(); const q = await queue(s);
  await q.enqueue(record("a"));
  assert.equal((await queue(s)).items[0].id, "a");
  assert.equal((await queue(s, "account-b")).items.length, 0);
});
test("location survives offline restart, retry, edit and clear without changing uncertain keys", async () => {
  const s = storage();
  const q = await queue(s);
  const location = '<b>Półka</b> file:///USB/folder';
  await q.enqueue({ ...record("location"), data: { ...record("location").data, location } });
  const restored = await queue(s);
  assert.equal(restored.items[0].data.location, location);
  await restored.sync(async () => { throw { status: 400 }; }, () => true);
  await restored.edit("location", { ...restored.items[0].data, location: null }, "cleared");
  assert.equal(restored.items[0].id, "cleared");
  assert.equal(restored.items[0].data.location, null);
  await restored.retry("cleared");
  await assert.rejects(restored.sync(async () => { throw new TypeError("offline"); }, () => true));
  const restarted = await queue(s);
  let sent;
  await restarted.sync(async (item) => { sent = item; }, () => true);
  assert.equal(sent.id, "cleared");
  assert.equal(sent.data.location, null);
  assert.throws(() => q.enqueue({ ...record("invalid"), data: { ...record("invalid").data, location: "x".repeat(1001) } }));
});
test("offline scan attachment id survives reload and reaches record sync", async () => {
  const s = storage();
  const q = await queue(s);
  const attachmentId = "11111111-1111-4111-8111-111111111111";
  await q.enqueue({
    ...record("scanned"),
    data: { ...record("scanned").data, attachmentId },
  });

  const restored = await queue(s);
  let sent;
  await restored.sync(async (item) => { sent = item.data; }, () => true);
  assert.equal(sent.attachmentId, attachmentId);
  assert.equal(restored.items.length, 0);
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

test("a definite rejection can be edited durably under a fresh key and waits for explicit retry", async () => {
  const s = storage(); const q = await queue(s);
  await q.enqueue(record("a"));
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  let generated = 0;
  await q.edit("a", { ...record("a").data, title: "Corrected", content: "Updated" }, () => {
    generated++; return "fresh-key";
  });
  assert.equal(generated, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(
    q.items.map(({ id, status, data }) => [id, status, data.title, data.content])
  )), [["fresh-key", "error", "Corrected", "Updated"]]);
  const restarted = await queue(s);
  assert.equal(restarted.items[0].id, "fresh-key");
  assert.equal(restarted.items[0].status, "error");
  const sent = [];
  await restarted.sync(async (item) => sent.push(item.id), () => true);
  assert.deepEqual(sent, [], "editing does not auto-upload");
  await restarted.retry("fresh-key");
  await restarted.sync(async (item) => sent.push([item.id, item.data.title]), () => true);
  assert.deepEqual(sent, [["fresh-key", "Corrected"]]);
  assert.equal(restarted.items.length, 0);
});

test("an unchanged edit retains its idempotency key through retry", async () => {
  const q = await queue(storage()); const original = record("same");
  await q.enqueue(original);
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  let generated = false;
  await q.edit("same", original.data, () => { generated = true; return "unused"; });
  assert.equal(generated, false);
  assert.equal(q.items[0].id, "same");
  await q.retry("same");
  const sent = [];
  await q.sync(async (item) => sent.push([item.id, item.data.title]), () => true);
  assert.deepEqual(sent, [["same", "same"]]);
});

test("repeated definite rejections remain editable when no request was uncertain", async () => {
  const q = await queue(storage()); await q.enqueue(record("rejected"));
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  await q.retry("rejected");
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  assert.equal(q.items[0].attemptCount, 2);
  assert.equal(q.items[0].editSafe, true);
  await q.edit("rejected", { ...record("rejected").data, title: "Corrected" }, "fresh-key");
  assert.equal(q.items[0].id, "fresh-key");
  assert.equal(q.items[0].status, "error");
});

test("edit storage failure preserves the old payload and identifier across reload", async () => {
  const s = storage(); const q = await queue(s); await q.enqueue(record("a"));
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  const before = s.data.get("account-a");
  s.fail = true;
  await assert.rejects(q.edit("a", { ...record("a").data, title: "Unsaved" }, "new-key"), QueueStorageError);
  assert.equal(s.data.get("account-a"), before);
  s.fail = false;
  const restarted = await queue(s);
  assert.equal(restarted.items[0].id, "a");
  assert.equal(restarted.items[0].data.title, "a");
  assert.equal(restarted.items[0].status, "error");
});

test("conflicts and legacy error entries cannot be edited with a new key", async () => {
  const s = storage(); const q = await queue(s); await q.enqueue(record("conflict"));
  await q.sync(async () => { throw { status: 409 }; }, () => true);
  await assert.rejects(q.edit("conflict", { ...record("conflict").data, title: "Changed" }, "new-key"),
    /earlier|earlier|duplikat|wcześniejszy|duplikat/i);
  assert.equal(q.items[0].id, "conflict");

  s.data.set("legacy", JSON.stringify([{ ...record("legacy"), status: "error", error: "Odmowa" }]));
  const legacy = await queue(s, "legacy");
  await assert.rejects(legacy.edit("legacy", { ...record("legacy").data, title: "Changed" }, "fresh"),
    /bezpiecznie|sprawdź/i);
  assert.equal(legacy.items[0].id, "legacy");
});

test("uncertain writes stay pending and retain their key; pending entries are not editable", async () => {
  const q = await queue(storage()); await q.enqueue(record("uncertain"));
  await assert.rejects(q.sync(async () => { throw new TypeError("offline"); }, () => true));
  await assert.rejects(q.edit("uncertain", { ...record("uncertain").data, title: "Changed" }, "new-key"),
    /tylko rekordy|edytować/i);
  const sent = [];
  await q.sync(async (item) => sent.push(item.id), () => true);
  assert.deepEqual(sent, ["uncertain"]);
});

test("a later 400 after an uncertain attempt cannot prove that rotating the key is safe", async () => {
  const q = await queue(storage()); await q.enqueue(record("history"));
  await assert.rejects(q.sync(async () => { throw new TypeError("lost response"); }, () => true));
  assert.equal(q.items[0].attemptCount, 1);
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  assert.equal(q.items[0].attemptCount, 2);
  assert.equal(q.items[0].editSafe, false);
  await assert.rejects(q.edit("history", { ...record("history").data, title: "Changed" }, "new-key"),
    /safely|sprawdź|utworzony/i);
  assert.equal(q.items[0].id, "history");
});

test("a remounted in-flight write treats a subsequent 400 as uncertain history", async () => {
  const s = storage();
  s.data.set("account-a", JSON.stringify([{
    ...record("possibly-acknowledged"),
    attemptCount: 1,
    requestInFlight: true,
    uncertain: false,
  }]));
  const q = await queue(s);
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  assert.equal(q.items[0].status, "error");
  assert.equal(q.items[0].uncertain, true);
  assert.equal(q.items[0].editSafe, false);
  await assert.rejects(q.edit("possibly-acknowledged",
    { ...record("possibly-acknowledged").data, title: "Changed" }, "fresh-key"), /bezpiecznie|niepewnego/i);
});

test("legacy records become editable only after the server proves tag validation rolled back", async () => {
  const s = storage();
  s.data.set("account-a", JSON.stringify([{
    ...record("legacy-tags"),
    status: "error",
    error: "Serwer odrzucił rekord.",
  }]));
  const q = await queue(s);
  await q.retry("legacy-tags");
  await q.sync(async () => {
    throw { status: 400, data: { error: "One or more tag IDs are invalid" } };
  }, () => true);
  assert.equal(q.items[0].attemptCount, 1);
  assert.equal(q.items[0].uncertain, false);
  assert.equal(q.items[0].editSafe, true);
  await q.edit("legacy-tags", { ...record("legacy-tags").data, tagIds: [] }, "corrected-tags");
  assert.equal(q.items[0].id, "corrected-tags");
});

test("the exact invalid-tags response safely resolves prior uncertain history; generic 400 does not", async () => {
  const q = await queue(storage()); await q.enqueue(record("uncertain-tags"));
  await assert.rejects(q.sync(async () => { throw new TypeError("lost response"); }, () => true));
  await q.sync(async () => {
    throw { status: 400, data: { error: "One or more tag IDs are invalid" } };
  }, () => true);
  assert.equal(q.items[0].editSafe, true);
  assert.equal(q.items[0].uncertain, false);
  await q.edit("uncertain-tags", { ...record("uncertain-tags").data, tagIds: [] }, "new-tags-key");
  assert.equal(q.items[0].id, "new-tags-key");

  const generic = await queue(storage()); await generic.enqueue(record("generic-400"));
  await assert.rejects(generic.sync(async () => { throw new TypeError("lost response"); }, () => true));
  await generic.sync(async () => { throw { status: 400, data: { error: "Bad request" } }; }, () => true);
  assert.equal(generic.items[0].editSafe, false);
  assert.equal(generic.items[0].uncertain, true);
  await assert.rejects(generic.edit("generic-400",
    { ...record("generic-400").data, title: "Changed" }, "unsafe-key"), /niepewnego/i);
});

test("edit validates title, content, and tag ids before changing local data", async () => {
  const q = await queue(storage()); await q.enqueue(record("a"));
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  const original = q.items[0].data;
  for (const invalid of [
    { ...original, title: "" },
    { ...original, title: "   " },
    { ...original, title: "x".repeat(501) },
    { ...original, content: null },
    { ...original, tagIds: [0] },
    { ...original, tagIds: [1.5] },
  ]) {
    await assert.rejects(() => q.edit("a", invalid, "new-key"), /Sprawdź tytuł/);
  }
  assert.deepEqual(q.items[0].data, original);
  assert.equal(q.items[0].id, "a");
});

test("remounted queues cannot edit or upload stale data racing a retry", async () => {
  const s = storage(); const q = await queue(s); await q.enqueue(record("a"));
  await q.sync(async () => { throw { status: 400 }; }, () => true);
  const remounted = await queue(s);
  await q.retry("a");
  await assert.rejects(remounted.edit("a", { ...record("a").data, title: "Raced" }, "new-key"),
    /tylko rekordy|edytować/i);

  let release; let started;
  const gate = new Promise((resolve) => { release = resolve; });
  const uploadStarted = new Promise((resolve) => { started = resolve; });
  const upload = q.sync(async () => { started(); await gate; }, () => true);
  await uploadStarted;
  await assert.rejects(remounted.edit("a", { ...record("a").data, title: "In flight" }, "another-key"),
    /tylko rekordy|edytować/i);
  release(); await upload;
  assert.equal((await queue(s)).items.length, 0);
});

test("stale pending snapshot cannot upload after another instance records a rejection", async () => {
  const s = storage(); const first = await queue(s); await first.enqueue(record("a"));
  const stale = await queue(s);
  await first.sync(async () => { throw { status: 400 }; }, () => true);
  const sent = [];
  await stale.sync(async (item) => sent.push(item.id), () => true);
  assert.deepEqual(sent, []);
});