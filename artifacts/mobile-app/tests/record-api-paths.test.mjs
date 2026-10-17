import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const generatedApi = fs.readFileSync(
  new URL("../../../lib/api-client-react/src/generated/api.ts", import.meta.url),
  "utf8",
);

function generatedUrl(operationName) {
  const start = generatedApi.indexOf(`export const ${operationName} =`);
  assert.notEqual(start, -1, `${operationName} should be generated`);
  const returnStatement = generatedApi
    .slice(start)
    .match(/return `([^`]+)`;/);
  assert.ok(returnStatement, `${operationName} should return a URL`);
  return returnStatement[1];
}

test("record update and delete routes stay separate from private source retrieval", () => {
  assert.equal(generatedUrl("getUpdateRecordUrl"), "/api/records/${id}");
  assert.equal(generatedUrl("getDeleteRecordUrl"), "/api/records/${id}");
  assert.equal(
    generatedUrl("getGetRecordSourceDocumentUrl"),
    "/api/records/${id}/source",
  );
});
