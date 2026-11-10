import pg from "pg";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertDevelopmentEnvironment } from "./development-environment.mjs";

function columnsFromExport(value) {
  const columns = value.split(",").map((column) => column.trim());
  if (!columns.every((column) => /^"[a-z_][a-z_0-9]*"$/.test(column))) return null;
  return columns.map((column) => column.slice(1, -1));
}

export function referenceIndexes(schema) {
  const referenced = new Set();
  for (const match of schema.matchAll(/REFERENCES "public"\."([a-z_][a-z_0-9]*)"\(([^)]+)\)/g)) {
    const columns = columnsFromExport(match[2]);
    if (columns) referenced.add(`${match[1]}:${columns.join(",")}`);
  }
  const indexes = [];
  for (const match of schema.matchAll(/^CREATE UNIQUE INDEX "([a-z_][a-z_0-9]*)" ON "([a-z_][a-z_0-9]*)" USING btree \(([^;\n]+)\);$/gm)) {
    const columns = columnsFromExport(match[3]);
    if (columns && referenced.has(`${match[2]}:${columns.join(",")}`)) {
      indexes.push({ name: match[1], table: match[2], columns, sql: match[0] });
    }
  }
  return indexes;
}

export async function prepareReferenceIndexes(client, schema) {
  let created = 0;
  for (const index of referenceIndexes(schema)) {
    const { rows: tables } = await client.query(
      "SELECT to_regclass($1)::oid AS oid",
      [`public.${index.table}`],
    );
    // Brand-new tables are still created by Drizzle, not by this preflight.
    if (!tables[0]?.oid) continue;
    const tableOid = tables[0].oid;
    const { rows: attributes } = await client.query(
      "SELECT attname FROM pg_attribute WHERE attrelid=$1 AND attnum>0 AND NOT attisdropped AND attname=ANY($2::text[])",
      [tableOid, index.columns],
    );
    if (attributes.length !== index.columns.length) continue;
    const { rows: existing } = await client.query(`
      SELECT i.indrelid AS table_oid, i.indisunique, i.indisvalid,
        i.indpred IS NULL AND i.indexprs IS NULL AS plain,
        ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
          WHERE k.ord<=i.indnkeyatts ORDER BY k.ord) AS columns
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_index i ON i.indexrelid=c.oid
      WHERE n.nspname='public' AND c.relname=$1
    `, [index.name]);
    if (existing.length) {
      const current = existing[0];
      if (current.table_oid !== tableOid || !current.indisunique || !current.indisvalid ||
          !current.plain || JSON.stringify(current.columns) !== JSON.stringify(index.columns)) {
        throw new Error(`Reference index ${index.name} exists with an unexpected definition; refusing to replace it.`);
      }
      continue;
    }
    // Only canonical, simple unique indexes; never drop, truncate, or replace.
    await client.query(index.sql);
    created++;
  }
  return created;
}

export function assertSchemaPushSucceeded({ code, stdout, stderr }) {
  const clean = (value) => value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  // This Drizzle version can print a PostgreSQL error yet exit with status 0.
  // Unexpected stderr is deliberately treated as failure, not ignored.
  if (code !== 0 || clean(stderr).trim() || /(^|\n)\s*error:/i.test(clean(stdout))) {
    throw new Error("Development schema push failed; workspace permission setup was not run.");
  }
}

async function main() {
  assertDevelopmentEnvironment();
  const require = createRequire(import.meta.url);
  const bin = path.join(path.dirname(require.resolve("drizzle-kit")), "bin.cjs");
  const config = fileURLToPath(new URL("../drizzle.config.ts", import.meta.url));
  const { stdout: schema } = await promisify(execFile)(
    process.execPath, [bin, "export", "--config", config],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  if (!schema.includes('CREATE TABLE "records"')) throw new Error("Canonical schema export is incomplete.");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('development-reference-keys'))");
    const created = await prepareReferenceIndexes(client, schema);
    await client.query("COMMIT");
    console.log(`Development reference-key preflight: ${created} missing indexes added.`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "push", "--config", config], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; process.stdout.write(chunk); });
    child.stderr.on("data", (chunk) => { stderr += chunk; process.stderr.write(chunk); });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
  assertSchemaPushSucceeded(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
