import assert from "node:assert/strict";
import test from "node:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import { rolesTable } from "../src/schema/roles.ts";

test("role names use the existing database unique constraint, not a replacement", () => {
  const config = getTableConfig(rolesTable);

  assert.equal(config.name, "roles");
  assert.equal(config.uniqueConstraints.length, 1);
  const constraint = config.uniqueConstraints[0];
  assert.equal(constraint.name, "roles_name_key");
  assert.deepEqual(constraint.columns.map((column) => column.name), ["name"]);
  assert.equal(rolesTable.name.notNull, true);
  // Column-level .unique() would introduce the conflicting roles_name_unique.
  assert.equal(rolesTable.name.isUnique, false);
});