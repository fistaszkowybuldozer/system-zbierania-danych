import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { parse } from "yaml";
import { validateReactTypes } from "../check-react-types.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const json = (path) => JSON.parse(readFileSync(resolve(root, path), "utf8"));
const workspace = {
  catalog: { "@types/react": "19.1.17", "@types/react-dom": "19.1.11" },
  overrides: { "@types/react": "catalog:", "@types/react-dom": "catalog:" },
};
const lock = () => ({
  packages: {
    "@types/react@19.1.17": {},
    "@types/react-dom@19.1.11": {},
  },
  snapshots: {
    "component@1.0.0(@types/react-dom@19.1.11(@types/react@19.1.17))": {},
  },
});

test("a single catalog-aligned graph passes", () => {
  assert.deepEqual(validateReactTypes(workspace, lock()), []);
});

for (const [name, secondVersion] of [
  ["@types/react", "19.2.14"],
  ["@types/react-dom", "19.2.3"],
]) {
  test(`a second transitive ${name} version fails even if app roots agree`, () => {
    const graph = lock();
    graph.packages[`${name}@${secondVersion}`] = {};
    assert.match(validateReactTypes(workspace, graph).join("\n"), /expected only/);
  });
}

test("a split React peer context fails even without a second packages entry", () => {
  const graph = lock();
  graph.snapshots["component@2.0.0(@types/react@19.2.14)"] = {};
  assert.match(validateReactTypes(workspace, graph).join("\n"), /19\.2\.14/);
});

test("missing, mismatched, or unpinned types fail explicitly", () => {
  assert.match(validateReactTypes(workspace, {}).join("\n"), /no locked version/);
  const graph = lock();
  delete graph.packages["@types/react@19.1.17"];
  graph.snapshots = {};
  graph.packages["@types/react@19.2.14"] = {};
  assert.match(validateReactTypes(workspace, graph).join("\n"), /expected only 19\.1\.17/);
  const loose = structuredClone(workspace);
  loose.catalog["@types/react"] = "^19.1.17";
  assert.match(validateReactTypes(loose, lock()).join("\n"), /exact version/);
});

test("removing a catalog override fails before split versions can return", () => {
  const changed = structuredClone(workspace);
  delete changed.overrides["@types/react"];
  assert.match(validateReactTypes(changed, lock()).join("\n"), /override/);
});

test("the current lockfile is aligned", () => {
  assert.deepEqual(validateReactTypes(
    parse(readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8")),
    parse(readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8")),
  ), []);
});

test("the command exits with failure and identifies a split graph", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "split-react-types-"));
  try {
    writeFileSync(resolve(directory, "pnpm-workspace.yaml"), JSON.stringify(workspace));
    const graph = lock();
    graph.packages["@types/react@19.2.14"] = {};
    writeFileSync(resolve(directory, "pnpm-lock.yaml"), JSON.stringify(graph));
    const result = spawnSync(process.execPath, [resolve(root, "scripts/check-react-types.mjs")], {
      cwd: directory, encoding: "utf8", timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /React type alignment failed/);
    assert.match(result.stderr, /19\.2\.14/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the gate runs frozen install and the canonical full workspace check", () => {
  const scripts = json("package.json").scripts;
  assert.match(scripts["check:dependencies"], /^pnpm install --frozen-lockfile && /);
  assert.match(scripts["check:dependencies"], /&& pnpm run typecheck$/);
  assert.match(scripts.typecheck, /^pnpm run typecheck:libs && /);
  assert.ok(scripts.typecheck.includes('--filter "./artifacts/**"'));
  assert.ok(scripts.typecheck.includes('--filter "./scripts"'));
  for (const name of readdirSync(resolve(root, "artifacts"))) {
    if (!existsSync(resolve(root, `artifacts/${name}/package.json`))) continue;
    const manifest = json(`artifacts/${name}/package.json`);
    assert.ok(manifest.scripts?.typecheck, `${name} must expose a typecheck`);
  }
  const references = new Set(json("tsconfig.json").references.map(({ path }) => path.replace(/^\.\//, "")));
  for (const name of readdirSync(resolve(root, "lib"))) {
    if (!existsSync(resolve(root, `lib/${name}/tsconfig.json`))) continue;
    assert.ok(references.has(`lib/${name}`), `${name} must be checked by the root solution`);
  }
});

test("GitHub checks every PR, including dependency-only changes", () => {
  const ci = parse(readFileSync(resolve(root, ".github/workflows/workspace-dependencies.yml"), "utf8"));
  assert.ok(Object.hasOwn(ci.on, "pull_request"));
  assert.ok(Object.hasOwn(ci.on, "push"));
  assert.equal(ci.on.pull_request, null); // No paths filter that can skip a required check.
  assert.ok(ci.jobs["workspace-dependency-gate"].steps.some(
    (step) => step.run === "pnpm run check:dependencies",
  ));
});

test("frozen install rejects an out-of-date manifest without updating the lockfile", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "dependency-gate-"));
  try {
    writeFileSync(resolve(directory, "package.json"), JSON.stringify({
      name: "stale-lock-test", private: true, dependencies: { "is-number": "7.0.0" },
    }));
    const staleLock = "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      is-number:\n        specifier: 6.0.0\n        version: 6.0.0\n";
    writeFileSync(resolve(directory, "pnpm-lock.yaml"), staleLock);
    const result = spawnSync("pnpm", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"], {
      cwd: directory, encoding: "utf8", timeout: 30000,
      env: { ...process.env, CI: "true" },
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /ERR_PNPM_OUTDATED_LOCKFILE/);
    assert.equal(readFileSync(resolve(directory, "pnpm-lock.yaml"), "utf8"), staleLock);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
