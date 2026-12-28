import { build } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertDevelopmentEnvironment } from "../../lib/db/scripts/development-environment.mjs";

globalThis.require = createRequire(import.meta.url);

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is required to run API database regression tests",
  );
}
assertDevelopmentEnvironment();

const apiDir = path.dirname(fileURLToPath(import.meta.url));
const tempDir = await mkdtemp(path.join(os.tmpdir(), "api-role-tests-"));
const testBundles = [
  "workflows.test",
  "document-analysis.test",
  "document-analysis-routes.test",
  "document-versions.test",
  "document-preview.test",
  "organization.test",
  "object-forms.test",
  "field-extraction.test",
  "workspaces.test",
  "roles.test",
  "record-history.test",
  "record-idempotency.test",
  "api-integration.test",
  "notifications.test",
  "reports.test",
  "record-views.test",
  "bulk-tag-retention.test",
  "work-management.test",
  "discussion.test",
  "mcp.test",
  "integration-api.test",
].filter((name) => !process.argv[2] || name.includes(process.argv[2])).map((name) => path.join(tempDir, `${name}.cjs`));

try {
  await build({
    entryPoints: [
      path.join(apiDir, "src/test/workflows.test.ts"),
      path.join(apiDir, "src/test/document-analysis.test.ts"),
      path.join(apiDir, "src/test/document-analysis-routes.test.ts"),
      path.join(apiDir, "src/test/document-versions.test.ts"),
      path.join(apiDir, "src/test/document-preview.test.ts"),
      path.join(apiDir, "src/test/organization.test.ts"),
      path.join(apiDir, "src/test/object-forms.test.ts"),
      path.join(apiDir, "src/test/field-extraction.test.ts"),
      path.join(apiDir, "src/test/workspaces.test.ts"),
      path.join(apiDir, "src/test/roles.test.ts"),
      path.join(apiDir, "src/test/record-history.test.ts"),
      path.join(apiDir, "src/test/record-idempotency.test.ts"),
      path.join(apiDir, "src/test/api-integration.test.ts"),
      path.join(apiDir, "src/test/notifications.test.ts"),
      path.join(apiDir, "src/test/reports.test.ts"),
      path.join(apiDir, "src/test/record-views.test.ts"),
      path.join(apiDir, "src/test/bulk-tag-retention.test.ts"),
      path.join(apiDir, "src/test/work-management.test.ts"),
      path.join(apiDir, "src/test/discussion.test.ts"),
      path.join(apiDir, "src/test/mcp.test.ts"),
      path.join(apiDir, "src/test/integration-api.test.ts"),
    ],
    bundle: true,
    platform: "node",
    format: "cjs",
    outdir: tempDir,
    outExtension: { ".js": ".cjs" },
    logLevel: "warning",
    plugins: [esbuildPluginPino({ transports: ["pino-pretty"] })],
  });

  let exitCode = 0;
  for (const testBundle of testBundles) {
    const result = await new Promise((resolve, reject) => {
      const isApiIntegrationTest = testBundle.endsWith(
        "/api-integration.test.cjs",
      );
      const isDocumentAnalysisRouteTest = testBundle.endsWith(
        "/document-analysis-routes.test.cjs",
      );
      // Give only this child a fake OCR provider configuration. Any existing
      // production AI values are replaced before the test process is spawned.
      const child = spawn(process.execPath, ["--test", testBundle], {
        env: isApiIntegrationTest
          ? {
              ...process.env,
              NODE_ENV: "development",
              AI_INTEGRATIONS_OPENAI_BASE_URL:
                "https://ocr-provider.invalid/v1",
              AI_INTEGRATIONS_OPENAI_API_KEY: "ephemeral-api-test-key",
            }
          : isDocumentAnalysisRouteTest
            ? { ...process.env, NODE_ENV: "test" }
          : process.env,
        stdio: "inherit",
      });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (signal) {
          reject(new Error(`Database tests exited from signal ${signal}`));
        } else {
          resolve(code ?? 1);
        }
      });
    });
    if (result !== 0) exitCode = result;
  }
  process.exitCode = exitCode;
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
