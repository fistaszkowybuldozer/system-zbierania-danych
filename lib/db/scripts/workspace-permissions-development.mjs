import pg from "pg";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Called only by the development post-merge setup. Never call during Publish
// or server startup. Refuse production markers rather than silently overriding.
if (process.env.NODE_ENV === "production" || process.env.REPLIT_ENVIRONMENT === "production" || process.env.REPLIT_DEPLOYMENT === "1") {
  throw new Error("Workspace grants may only be installed in verified development.");
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  // drizzle-kit push in this installed version creates policy names/roles but
  // omits USING / WITH CHECK expressions. Its export serializer is correct.
  // Re-apply ONLY the policy definitions produced by the canonical schema,
  // never an independently maintained copy of the authorization conditions.
  const require = createRequire(import.meta.url);
  const config = fileURLToPath(new URL("../drizzle.config.ts", import.meta.url));
  const bin = path.join(path.dirname(require.resolve("drizzle-kit")), "bin.cjs");
  const { stdout } = await promisify(execFile)(process.execPath, [bin, "export", "--config", config], { maxBuffer: 4 * 1024 * 1024 });
  const definitions = stdout.match(/^CREATE POLICY [\s\S]*?;$/gm) ?? [];
  if (definitions.length !== 46) throw new Error(`Expected 46 workspace policies, received ${definitions.length}`);
  await client.query("BEGIN");
  for (const definition of definitions) {
    const alter = definition.replace(
      /^CREATE POLICY ("[a-z_]+") ON ("[a-z_]+") AS PERMISSIVE FOR (SELECT|INSERT|UPDATE|DELETE) TO "workspace_runtime"/,
      'ALTER POLICY $1 ON $2 TO "workspace_runtime"',
    );
    if (!alter.startsWith("ALTER POLICY") || !/\b(USING|WITH CHECK)\b/.test(alter)) throw new Error("Invalid workspace policy export");
    await client.query(alter);
  }
  await client.query(await readFile(new URL("./workspace-permissions.sql", import.meta.url), "utf8"));
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally { await client.end(); }
