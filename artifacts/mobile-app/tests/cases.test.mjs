import assert from "node:assert/strict";
import { test } from "node:test";
import {
  flattenFolderTree, folderAndDescendants, folderDestinations, folderPath,
  nextTemplateDescription, canLinkAs, impactMatches,
} from "../lib/cases.ts";

const folders = [
  { id: 1, name: "Root", parentId: null, archived: false },
  { id: 2, name: "Child", parentId: 1, archived: false },
  { id: 3, name: "Archived", parentId: 2, archived: true },
  { id: 4, name: "Under archived", parentId: 3, archived: false },
];
test("mobile folders preserve hierarchy and exclude cycles and archived destinations", () => {
  assert.deepEqual(flattenFolderTree(folders, true).map((n) => [n.folder.id, n.depth]), [[1, 0], [2, 1], [3, 2], [4, 3]]);
  assert.deepEqual(folderPath(folders, 4), ["Root", "Child", "Archived", "Under archived"]);
  assert.deepEqual([...folderAndDescendants(folders, 2)], [2, 3, 4]);
  assert.deepEqual(folderDestinations(folders).map((n) => n.folder.id), [1, 2]);
  assert.deepEqual(folderDestinations(folders, folderAndDescendants(folders, 1)), []);
});
test("mobile case templates preserve manual edits and object links require a type", () => {
  assert.equal(nextTemplateDescription("", null, "First").description, "First");
  assert.equal(nextTemplateDescription("First", "First", "Next").description, "Next");
  assert.deepEqual(nextTemplateDescription("My notes", "First", "Next"), { description: "My notes", lastAuto: "First", blocked: true });
  assert.equal(canLinkAs("object", { typedObject: null }), false);
  assert.equal(canLinkAs("object", { typedObject: { typeId: 1 } }), true);
  assert.equal(canLinkAs("document", {}), true);
});
test("mobile confirmations cannot submit stale entity data with a fresh preview version", () => {
  assert.equal(impactMatches(1, 2), false);
  assert.equal(impactMatches(undefined, 1), false);
  assert.equal(impactMatches(2, 2), true);
});
