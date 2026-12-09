import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSchemaPushSucceeded,
  prepareReferenceIndexes,
  referenceIndexes,
  referenceUniqueConstraints,
} from "../scripts/push-schema-development.mjs";

const schema = `
ALTER TABLE "case_links" ADD CONSTRAINT "record_fk" FOREIGN KEY ("workspace_id","record_id") REFERENCES "public"."records"("workspace_id","id");
CREATE UNIQUE INDEX "records_workspace_id_unique_idx" ON "records" USING btree ("workspace_id","id");
CREATE UNIQUE INDEX "unrelated_idx" ON "other" USING btree ("name");
`;

const constraintSchema = `
CREATE TABLE "records" (
  "workspace_id" integer NOT NULL,
  "id" serial PRIMARY KEY NOT NULL,
  CONSTRAINT "records_workspace_id_unique" UNIQUE("workspace_id","id")
);
ALTER TABLE "case_links" ADD CONSTRAINT "record_fk" FOREIGN KEY ("workspace_id","record_id") REFERENCES "public"."records"("workspace_id","id");
`;

test("preflight selects only canonical indexes required by references", () => {
  const indexes = referenceIndexes(schema);
  assert.equal(indexes.length, 1);
  assert.equal(indexes[0].name, "records_workspace_id_unique_idx");
  assert.deepEqual(indexes[0].columns, ["workspace_id", "id"]);
});

test("preflight creates a missing prerequisite on an existing populated table", async () => {
  const writes: string[] = [];
  const client = { query: async (sql: string) => {
    if (sql.includes("to_regclass")) return { rows: [{ oid: 123 }] };
    if (sql.includes("SELECT attname")) return { rows: [{ attname: "workspace_id" }, { attname: "id" }] };
    if (sql.includes("FROM pg_class")) return { rows: [] };
    writes.push(sql);
    return { rows: [] };
  } };
  assert.equal(await prepareReferenceIndexes(client, schema), 1);
  assert.deepEqual(writes, [referenceIndexes(schema)[0].sql]);
  assert.ok(!writes.some((sql) => /DROP|TRUNCATE|DELETE/i.test(sql)));
});

test("preflight is idempotent and refuses an incompatible existing index", async () => {
  let valid = true;
  const client = { query: async (sql: string) => {
    if (sql.includes("to_regclass")) return { rows: [{ oid: 123 }] };
    if (sql.includes("SELECT attname")) return { rows: [{ attname: "workspace_id" }, { attname: "id" }] };
    if (sql.includes("FROM pg_class")) {
      assert.match(sql, /a\.attname::text/);
      return { rows: [{
        table_oid: 123, indisunique: valid, indisvalid: true, plain: true, columns: ["workspace_id", "id"],
      }] };
    }
    assert.fail("an existing index must not be rewritten");
  } };
  assert.equal(await prepareReferenceIndexes(client, schema), 0);
  valid = false;
  await assert.rejects(prepareReferenceIndexes(client, schema), /refusing to replace/);
});

test("new tables are left for the schema synchronizer", async () => {
  const client = { query: async (sql: string) => {
    assert.match(sql, /to_regclass/);
    return { rows: [{ oid: null }] };
  } };
  assert.equal(await prepareReferenceIndexes(client, schema), 0);
});

test("a reported SQL error cannot be mistaken for a successful push", () => {
  assert.doesNotThrow(() => assertSchemaPushSucceeded({ code: 0, stdout: "No changes detected", stderr: "" }));
  for (const result of [
    { code: 1, stdout: "", stderr: "" },
    { code: 0, stdout: "", stderr: 'error: there is no unique constraint matching given keys' },
    { code: 0, stdout: "\u001b[31merror: foreign key failed", stderr: "" },
    { code: 0, stdout: "", stderr: "unexpected database warning" },
  ]) {
    assert.throws(() => assertSchemaPushSucceeded(result), /permission setup was not run/);
  }
});

test("preflight selects referenced unique constraints and promotes a matching standalone index", async () => {
  const constraints = referenceUniqueConstraints(constraintSchema);
  assert.equal(constraints.length, 1);
  assert.equal(constraints[0].name, "records_workspace_id_unique");
  assert.deepEqual(constraints[0].columns, ["workspace_id", "id"]);

  const writes: string[] = [];
  const client = { query: async (sql: string) => {
    if (sql.includes("to_regclass")) return { rows: [{ oid: 123 }] };
    if (sql.includes("SELECT attname")) return { rows: [{ attname: "workspace_id" }, { attname: "id" }] };
    if (sql.includes("FROM pg_index")) return { rows: [{ index_name: "records_workspace_id_unique_idx" }] };
    if (sql.includes("FROM pg_constraint")) return { rows: [] };
    writes.push(sql);
    return { rows: [] };
  } };
  assert.equal(await prepareReferenceIndexes(client, constraintSchema), 1);
  assert.deepEqual(writes, [
    'ALTER TABLE "public"."records" ADD CONSTRAINT "records_workspace_id_unique" UNIQUE USING INDEX "records_workspace_id_unique_idx";',
  ]);
});
