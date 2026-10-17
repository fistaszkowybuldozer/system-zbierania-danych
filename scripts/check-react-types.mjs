import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";

const typePackages = ["@types/react", "@types/react-dom"];

// Inspect the committed graph, including transitive peer contexts, not just
// direct application dependencies. A deduped app root can hide split JSX types.
export function validateReactTypes(workspace, lockfile) {
  const errors = [];
  for (const name of typePackages) {
    const expected = workspace.catalog?.[name];
    if (typeof expected !== "string" || !/^\d+\.\d+\.\d+$/.test(expected)) {
      errors.push(`${name}: the workspace catalog must pin an exact version`);
      continue;
    }
    if (workspace.overrides?.[name] !== "catalog:") {
      errors.push(`${name}: keep the workspace override linked to catalog:`);
    }
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`${escaped}@(\\d+\\.\\d+\\.\\d+(?:-[\\w.-]+)?)`, "g");
    const graphKeys = [
      ...Object.keys(lockfile.packages ?? {}),
      ...Object.keys(lockfile.snapshots ?? {}),
    ];
    const versions = new Set(
      graphKeys.flatMap((key) => [...key.matchAll(pattern)].map((match) => match[1])),
    );
    if (versions.size !== 1 || !versions.has(expected)) {
      errors.push(
        `${name}: expected only ${expected}, found ${[...versions].sort().join(", ") || "no locked version"}`,
      );
    }
  }
  return errors;
}

export function checkReactTypes(root = process.cwd()) {
  const workspace = parse(readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8"));
  const lockfile = parse(readFileSync(resolve(root, "pnpm-lock.yaml"), "utf8"));
  const errors = validateReactTypes(workspace, lockfile);
  if (errors.length) {
    throw new Error(`React type alignment failed:\n- ${errors.join("\n- ")}`);
  }
  console.log("React types are aligned across the full lockfile graph.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    checkReactTypes();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
