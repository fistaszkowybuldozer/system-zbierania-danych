import { build } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

globalThis.require = createRequire(import.meta.url);

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is required to run API database regression tests",
  );
}

const apiDir = path.dirname(fileURLToPath(import.meta.url));
const tempDir = await mkdtemp(path.join(os.tmpdir(), "api-role-tests-"));
const testBundle = path.join(tempDir, "roles.test.cjs");

try {
  await build({
    entryPoints: [path.join(apiDir, "src/test/roles.test.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outdir: tempDir,
    outExtension: { ".js": ".cjs" },
    logLevel: "warning",
    plugins: [esbuildPluginPino({ transports: ["pino-pretty"] })],
  });

  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--test", testBundle], {
      env: process.env,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) {
        reject(new Error(`Role tests exited from signal ${signal}`));
      } else {
        resolve(code ?? 1);
      }
    });
  });
  process.exitCode = exitCode;
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
