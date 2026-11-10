import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { assertDevelopmentEnvironment } from "../scripts/development-environment.mjs";

const workspace = { REPLIT_DEV_DOMAIN: "workspace.invalid" };

test("a platform production marker does not misclassify a development workspace", () => {
  assert.doesNotThrow(() => assertDevelopmentEnvironment({
    ...workspace,
    REPLIT_ENVIRONMENT: "production",
  }));
});

test("production applications and deployments are rejected even with a workspace domain", () => {
  for (const markers of [{ NODE_ENV: "production" }, { REPLIT_DEPLOYMENT: "1" }]) {
    assert.throws(
      () => assertDevelopmentEnvironment({ ...workspace, ...markers }),
      /forbidden/,
    );
  }
});

test("an absent development workspace fails closed", () => {
  for (const env of [{}, { NODE_ENV: "development" }, { REPLIT_DEV_DOMAIN: " " }]) {
    assert.throws(() => assertDevelopmentEnvironment(env), /development workspace/);
  }
});

test("the CLI rejects a deployment before database dependencies are loaded", () => {
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL("../scripts/development-environment.mjs", import.meta.url)),
  ], { env: { ...workspace, REPLIT_DEPLOYMENT: "1" }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /forbidden/);
});

test("post-merge and schema push check the environment before database changes", () => {
  const script = readFileSync(new URL("../../../scripts/post-merge.sh", import.meta.url), "utf8");
  const guardIndex = script.indexOf("node lib/db/scripts/development-environment.mjs");
  assert.ok(guardIndex >= 0 && guardIndex < script.indexOf("pnpm install"));
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const name of ["push", "push-force"]) {
    assert.ok(pkg.scripts[name].startsWith("node scripts/development-environment.mjs && "));
  }
});
