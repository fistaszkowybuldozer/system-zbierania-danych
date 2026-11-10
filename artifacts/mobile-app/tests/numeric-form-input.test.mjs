import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const compile = (url) => ts.transpileModule(fs.readFileSync(url, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText;
const shared = { exports: {} };
vm.runInNewContext(compile(new URL("../../../lib/api-client-react/src/forms.ts", import.meta.url)), {
  module: shared, exports: shared.exports,
});
function harness(value) {
  const slots = []; let cursor = 0; let effects = [];
  const React = {
    __esModule: true,
    createElement: (type, props) => ({ type, props }),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (next) => { slots[index] = next; }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useEffect(effect, deps) {
      const index = cursor++;
      if (!slots[index] || deps.some((dep, i) => !Object.is(dep, slots[index][i]))) effects.push(effect);
      slots[index] = deps;
    },
  };
  React.default = React;
  const module = { exports: {} };
  vm.runInNewContext(compile(new URL("../components/NumericFormInput.tsx", import.meta.url)), {
    module, exports: module.exports,
    require(name) {
      if (name === "react") return React;
      if (name === "react-native") return { TextInput: "TextInput" };
      if (name === "@workspace/api-client-react/forms") return shared.exports;
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const props = { value, testID: "numeric", accessibilityLabel: "Kwota", onChangeValue(next) { props.value = next; } };
  const render = () => {
    cursor = 0; effects = [];
    let node = module.exports.NumericFormInput(props);
    for (const effect of effects) effect();
    cursor = 0;
    node = module.exports.NumericFormInput(props);
    return node;
  };
  return { props, render };
}
test("native number control types decimals one character at a time without dropping separators or zeros", () => {
  for (const typed of ["1.50", "-1,50", "0.05", ".5"]) {
    const app = harness(null);
    let expected = "";
    for (const character of typed) {
      const input = app.render();
      expected += character;
      input.props.onChangeText(input.props.value + character);
      assert.equal(app.render().props.value, expected);
    }
    assert.equal(app.props.value, Number(typed.replace(",", ".")));
    assert.equal(app.render().props.keyboardType, "numbers-and-punctuation");
  }
});
test("native number control preserves incomplete edits, clearing, disabled props and external updates", () => {
  const app = harness(1.5);
  app.render().props.onChangeText("1.");
  assert.equal(app.props.value, "1.");
  assert.equal(app.render().props.value, "1.");
  app.render().props.onChangeText("-");
  assert.equal(app.props.value, "-");
  app.render().props.onChangeText("");
  assert.equal(app.props.value, null);
  app.props.value = 2.75;
  assert.equal(app.render().props.value, "2.75");
  app.props.editable = false;
  assert.equal(app.render().props.editable, false);
});
