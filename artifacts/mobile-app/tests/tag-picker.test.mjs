import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const source = fs.readFileSync(path.join(root, "components/TagPicker.tsx"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
    esModuleInterop: true },
}).outputText;

function renderTagPicker(props) {
  const React = {
    createElement(type, elementProps, ...children) {
      return { type, props: { ...elementProps, children } };
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    React,
    module,
    exports: module.exports,
    require: (name) => {
      if (name === "@expo/vector-icons") return { Feather: "Feather" };
      if (name === "react-native") {
        return {
          StyleSheet: { create: (styles) => styles },
          Text: "Text",
          TouchableOpacity: "TouchableOpacity",
          View: "View",
        };
      }
      if (name === "@/hooks/useColors") {
        return {
          useColors: () => ({
            border: "#d0d0d0",
            muted: "#eeeeee",
            mutedForeground: "#666666",
          }),
        };
      }
      assert.fail(`Unexpected TagPicker dependency ${name}`);
    },
  });
  return module.exports.TagPicker(props);
}

function findByTestId(node, testID) {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testID);
      if (found) return found;
    }
    return undefined;
  }
  if (node.props?.testID === testID) return node;
  return findByTestId(node.props?.children, testID);
}

test("renders actual selectable tag chips with checked accessibility state", () => {
  const toggled = [];
  const tree = renderTagPicker({
    tags: [
      { id: 12, name: "Faktura", color: "#234567" },
      { id: 13, name: "Raport", color: "#abcdef" },
    ],
    selected: [12],
    onToggle: (id) => toggled.push(id),
  });
  const selectedChip = findByTestId(tree, "tag-chip-12");
  const unselectedChip = findByTestId(tree, "tag-chip-13");

  assert.equal(tree.type, "View");
  assert.equal(tree.props.accessibilityRole, "list");
  assert.equal(selectedChip.props.accessibilityRole, "checkbox");
  assert.equal(selectedChip.props.accessibilityLabel, "Tag Faktura");
  assert.equal(selectedChip.props.accessibilityState.checked, true);
  assert.equal(selectedChip.props.style[1].borderColor, "#234567");
  assert.equal(unselectedChip.props.accessibilityState.checked, false);

  selectedChip.props.onPress();
  unselectedChip.props.onPress();
  assert.deepEqual(toggled, [12, 13]);
});

test("disabled tag chips reject presses and empty collections show the empty state", () => {
  const tree = renderTagPicker({
    tags: [{ id: 2, name: "Umowa", color: "#aabbcc" }],
    selected: [],
    disabled: true,
    onToggle() {},
  });
  const chip = findByTestId(tree, "tag-chip-2");
  assert.equal(chip.props.disabled, true);
  assert.equal(chip.props.accessibilityState.disabled, true);
  // The real TouchableOpacity host suppresses onPress when disabled; assert the
  // disabled prop instead of manually invoking an event RN would not dispatch.

  const empty = renderTagPicker({ tags: [], selected: [], onToggle() {} });
  assert.equal(empty.type, "Text");
  assert.equal(empty.props.children[0], "Brak dostępnych tagów");
});