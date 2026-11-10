import { test } from "node:test";
import assert from "node:assert/strict";
import { canLinkAs, flattenFolderTree, folderAndDescendants, folderPath, nextTemplateDescription } from "./cases.ts";

const folders = [
  { id: 1, name: "Zarząd", parentId: null, archived: false },
  { id: 2, name: "Umowy", parentId: 1, archived: false },
  { id: 3, name: "Archiwum", parentId: 2, archived: true },
  { id: 4, name: "Biuro", parentId: null, archived: false },
  { id: 5, name: "Sierota", parentId: 99, archived: false },
];

test("tree is depth-first, sorted and hides archived unless requested", () => {
  assert.deepEqual(flattenFolderTree(folders, false).map((n) => [n.folder.id, n.depth]), [[4, 0], [5, 0], [1, 0], [2, 1]]);
  assert.ok(flattenFolderTree(folders, true).some((n) => n.folder.id === 3 && n.depth === 2));
});

test("descendants exclude invalid move targets", () => {
  assert.deepEqual([...folderAndDescendants(folders, 1)].sort(), [1, 2, 3]);
});

test("path resolves names", () => {
  assert.deepEqual(folderPath(folders, 3), ["Zarząd", "Umowy", "Archiwum"]);
});

test("template never overwrites manual description", () => {
  assert.deepEqual(nextTemplateDescription("", null, "A"), { description: "A", lastAuto: "A", blocked: false });
  assert.deepEqual(nextTemplateDescription("A", "A", "B"), { description: "B", lastAuto: "B", blocked: false });
  assert.deepEqual(nextTemplateDescription("ręcznie", "A", "B"), { description: "ręcznie", lastAuto: "A", blocked: true });
});

test("object links require typed record", () => {
  assert.equal(canLinkAs("object", { typedObject: null }), false);
  assert.equal(canLinkAs("object", { typedObject: { typeId: 1 } }), true);
  assert.equal(canLinkAs("document", {}), true);
});

test("archived ancestors are not destinations; stale impact is not confirmable", async () => {
  const { folderDestinations, impactMatches } = await import("./cases.ts");
  const fs = [
    { id: 1, name: "A", parentId: null, archived: true },
    { id: 2, name: "B", parentId: 1, archived: false },
    { id: 3, name: "C", parentId: null, archived: false },
  ];
  assert.deepEqual(folderDestinations(fs).map((n) => n.folder.id), [3]);
  assert.equal(impactMatches(3, 4), false);
  assert.equal(impactMatches(4, 4), true);
});
