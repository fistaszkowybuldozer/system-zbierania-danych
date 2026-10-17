import assert from "node:assert/strict";
import { test } from "node:test";
import { reportQueryConfigSchema } from "../src/lib/report-query-config.ts";

test("report query configuration accepts only supported types and required parameters", () => {
  for (const type of ["count_by_tag", "count_by_source", "count_by_month"]) {
    assert.deepEqual(reportQueryConfigSchema.parse({ type }), { type });
  }
  assert.deepEqual(
    reportQueryConfigSchema.parse({ type: "records_by_tag", tagId: 42 }),
    { type: "records_by_tag", tagId: 42 },
  );

  for (const invalid of [
    { type: "raw_sql", sql: "select 1" },
    { type: "records_by_tag" },
    { type: "records_by_tag", tagId: 0 },
    { type: "records_by_tag", tagId: 1.5 },
    { type: "count_by_tag", tagId: 42 },
  ]) {
    assert.equal(reportQueryConfigSchema.safeParse(invalid).success, false);
  }
});
