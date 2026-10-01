import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import pg from "pg";

const exec = promisify(execFile);
const packageDir = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const drizzleBin = path.join(path.dirname(require.resolve("drizzle-kit")), "bin.cjs");
const destructiveOutput = /\b(truncat\w*|delete|drop|data loss)\b/i;

// Never inherit project database credentials, service settings, or dotenv files.
const isolatedEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  LANG: "C",
};

async function push(config: string, cwd: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [drizzleBin, "push", "--config", config, "--verbose"], {
      cwd,
      env: isolatedEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let failure: Error | undefined;
    const stop = (message: string) => {
      failure ??= new Error(message);
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("Drizzle push timed out (possibly waiting for a prompt)"), 30_000);
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (destructiveOutput.test(output)) stop("Drizzle proposed a destructive change");
      if (output.length > 1_000_000) stop("Drizzle output exceeded the test limit");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    // No answers are supplied: any destructive or interactive prompt must fail.
    child.stdin.end();
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure || code !== 0) {
        reject(new Error(`${failure?.message ?? `Drizzle exited with ${code}`}\n${output}`));
      } else {
        resolve(output);
      }
    });
  });
}

test("installed Drizzle preserves populated roles and assignments during an additive push", { timeout: 90_000 }, async () => {
  // A separate cluster, with TCP disabled and a private Unix socket, cannot
  // connect to either the development or production database.
  const cluster = await mkdtemp(path.join(tmpdir(), "roles-pg-"));
  // Keep generated schema beneath this package so its imports use the installed
  // dependencies. Drizzle runs from here, not from the project dotenv directory.
  const fixture = await mkdtemp(path.join(packageDir, "tests", ".roles-push-"));
  const data = path.join(cluster, "data");
  const client = new pg.Client({
    host: cluster,
    port: 5432,
    user: "roles_fixture",
    database: "postgres",
    password: "fixture-only",
    connectionTimeoutMillis: 5_000,
  });
  let started = false;
  try {
    await exec("initdb", ["-D", data, "--username=roles_fixture", "--auth=trust", "--no-locale", "--encoding=UTF8"], {
      env: isolatedEnv, timeout: 20_000,
    });
    await exec("pg_ctl", ["-D", data, "-l", path.join(cluster, "postgres.log"), "-w", "-t", "10", "start",
      "-o", `-c listen_addresses='' -c unix_socket_directories='${cluster}' -c port=5432`], {
      env: isolatedEnv, timeout: 15_000,
    });
    started = true;
    await client.connect();
    // SQL is independent of the current Drizzle schema: it models the existing
    // database constraint rather than generating the same potential bug twice.
    await client.query(`
      CREATE TABLE roles (
        id serial PRIMARY KEY,
        name text NOT NULL,
        description text NOT NULL DEFAULT '',
        CONSTRAINT roles_name_key UNIQUE (name)
      );
      CREATE TABLE users (
        id text PRIMARY KEY,
        role_id integer NOT NULL,
        CONSTRAINT users_role_id_roles_id_fk FOREIGN KEY (role_id) REFERENCES roles(id)
      );
      INSERT INTO roles (name, description) VALUES
        ('administrator', 'Admin fixture'), ('operator', 'Operator fixture'), ('viewer', '');
      INSERT INTO users (id, role_id) VALUES
        ('fixture-admin', 1), ('fixture-operator', 2), ('fixture-viewer', 3), ('fixture-viewer-2', 3);
    `);
    const snapshot = async () => ({
      roles: (await client.query("SELECT id, name, description FROM roles ORDER BY id")).rows,
      users: (await client.query("SELECT id, role_id FROM users ORDER BY id")).rows,
    });
    const before = await snapshot();
    const config = path.join(fixture, "drizzle.config.ts");
    await writeFile(config, `
      export default {
        dialect: "postgresql",
        schema: ${JSON.stringify(path.join(fixture, "schema.ts"))},
        dbCredentials: { host: ${JSON.stringify(cluster)}, port: 5432,
          user: "roles_fixture", password: "fixture-only", database: "postgres", ssl: false }
      };
    `);
    const schema = `
      import { pgTable, text, integer } from "drizzle-orm/pg-core";
      import { rolesTable } from "../../src/schema/roles";
      export { rolesTable };
      export const users = pgTable("users", {
        id: text("id").primaryKey(),
        roleId: integer("role_id").notNull().references(() => rolesTable.id)
      });
      export const additiveProbe = pgTable("schema_push_probe", {
        id: integer("id").primaryKey(),
        note: text("note")
      });
    `;
    await writeFile(path.join(fixture, "schema.ts"), schema);
    const output = await push(config, fixture);
    assert.doesNotMatch(output, destructiveOutput);
    assert.match(output, /Changes applied/i, "push must apply changes, not silently cancel");
    assert.deepEqual(await snapshot(), before, "all role rows and user assignments must survive");
    assert.deepEqual(
      (await client.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'schema_push_probe' ORDER BY ordinal_position`)).rows,
      [{ column_name: "id" }, { column_name: "note" }],
      "the unrelated additive table must actually exist",
    );
    assert.deepEqual(
      (await client.query(`SELECT conname FROM pg_constraint
        WHERE conrelid = 'roles'::regclass AND contype = 'u'`)).rows,
      [{ conname: "roles_name_key" }],
    );
    // Negative control: reproduce the old mismatch to prove that the guard
    // detects a truncation prompt, even if Drizzle exits with status zero.
    await writeFile(path.join(fixture, "schema.ts"), schema.replace(
      'import { rolesTable } from "../../src/schema/roles";',
      `import { serial, unique } from "drizzle-orm/pg-core";
       const rolesTable = pgTable("roles", {
         id: serial("id").primaryKey(),
         name: text("name").notNull(),
         description: text("description").notNull().default("")
       }, (table) => [unique("roles_name_unique").on(table.name)]);`,
    ));
    await assert.rejects(push(config, fixture), /Drizzle proposed a destructive change/);
    assert.deepEqual(await snapshot(), before, "rejecting the unsafe push must preserve data too");
  } finally {
    try {
      await client.end();
    } finally {
      try {
        // Also clean up a server that started but whose readiness check failed.
        if (started || existsSync(path.join(data, "postmaster.pid"))) {
          await exec("pg_ctl", ["-D", data, "-w", "-t", "10", "stop", "-m", "immediate"], {
            env: isolatedEnv, timeout: 15_000,
          });
        }
      } finally {
        await rm(fixture, { recursive: true, force: true });
        // Do not remove a live cluster if stopping PostgreSQL failed.
        if (!existsSync(path.join(data, "postmaster.pid"))) {
          await rm(cluster, { recursive: true, force: true });
        }
      }
    }
  }
});