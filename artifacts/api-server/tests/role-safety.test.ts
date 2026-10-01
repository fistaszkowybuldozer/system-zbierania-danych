import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  syncAuthenticatedUserRole,
  updateUserRole,
} from "../src/lib/role-management.ts";
import {
  DEFAULT_ROLES,
  seedDefaultRoles,
} from "../src/lib/role-seeding.ts";

type Role = { id: number; name: string; description: string };
type User = { id: string; email: string; roleId: number };

class MemoryRoleStore {
  readonly roles = new Map<number, Role>();
  readonly users = new Map<string, User>();

  async getUserRoleId(userId: string): Promise<number | null> {
    return this.users.get(userId)?.roleId ?? null;
  }

  async getRoleNameById(roleId: number): Promise<string | null> {
    return this.roles.get(roleId)?.name ?? null;
  }

  async getRoleIdByName(roleName: string): Promise<number | null> {
    return (
      [...this.roles.values()].find((role) => role.name === roleName)?.id ??
      null
    );
  }

  async createUser(user: User): Promise<void> {
    this.users.set(user.id, user);
  }

  async updateUserRole(userId: string, roleId: number): Promise<boolean> {
    const user = this.users.get(userId);
    if (!user) return false;
    this.users.set(userId, { ...user, roleId });
    return true;
  }

  addRole(role: Role): void {
    this.roles.set(role.id, role);
  }
}

function defaultRoleStore(): MemoryRoleStore {
  const store = new MemoryRoleStore();
  for (const role of DEFAULT_ROLES) store.addRole({ ...role });
  return store;
}

test("first authenticated request creates a user with the viewer role found by name", async () => {
  const store = defaultRoleStore();
  store.roles.delete(3);
  store.addRole({ id: 83, name: "viewer", description: "Read-only" });

  const user = await syncAuthenticatedUserRole(store, {
    id: "clerk-new-user",
    email: "new-user@example.invalid",
  });

  assert.deepEqual(user, { userId: "clerk-new-user", role: "viewer" });
  assert.deepEqual(store.users.get("clerk-new-user"), {
    id: "clerk-new-user",
    email: "new-user@example.invalid",
    roleId: 83,
  });
});

test("existing users keep their assigned role at sign-in", async () => {
  const store = defaultRoleStore();
  store.users.set("clerk-existing-user", {
    id: "clerk-existing-user",
    email: "existing@example.invalid",
    roleId: 2,
  });

  const result = await syncAuthenticatedUserRole(store, {
    id: "clerk-existing-user",
    email: "ignored@example.invalid",
  });

  assert.deepEqual(result, {
    userId: "clerk-existing-user",
    role: "operator",
  });
  assert.equal(store.users.get("clerk-existing-user")?.roleId, 2);
});

test("a missing viewer role fails sign-in instead of creating an invalid account", async () => {
  const store = defaultRoleStore();
  store.roles.delete(3);

  await assert.rejects(
    syncAuthenticatedUserRole(store, {
      id: "clerk-new-user",
      email: "new-user@example.invalid",
    }),
    /Viewer role not found/,
  );
  assert.equal(store.users.has("clerk-new-user"), false);
});

test("an existing assignment that no longer maps to a supported role fails explicitly", async () => {
  const store = defaultRoleStore();
  store.addRole({ id: 99, name: "auditor", description: "Legacy role" });
  store.users.set("clerk-legacy-user", {
    id: "clerk-legacy-user",
    email: "legacy@example.invalid",
    roleId: 99,
  });

  await assert.rejects(
    syncAuthenticatedUserRole(store, {
      id: "clerk-legacy-user",
      email: "legacy@example.invalid",
    }),
    /missing or unsupported role assignment/,
  );
});

test("role updates accept supported roles and leave assignments unchanged for invalid input", async () => {
  const store = defaultRoleStore();
  store.users.set("clerk-target-user", {
    id: "clerk-target-user",
    email: "target@example.invalid",
    roleId: 3,
  });

  assert.deepEqual(
    await updateUserRole(store, "clerk-target-user", "operator"),
    { status: "updated", role: "operator" },
  );
  assert.equal(store.users.get("clerk-target-user")?.roleId, 2);

  assert.deepEqual(
    await updateUserRole(store, "clerk-target-user", "auditor"),
    { status: "invalid-role" },
  );
  assert.equal(store.users.get("clerk-target-user")?.roleId, 2);
});

test("role updates report missing database roles and users without changing assignments", async () => {
  const store = defaultRoleStore();
  store.users.set("clerk-target-user", {
    id: "clerk-target-user",
    email: "target@example.invalid",
    roleId: 3,
  });
  store.roles.delete(2);

  assert.deepEqual(
    await updateUserRole(store, "clerk-target-user", "operator"),
    { status: "role-not-found" },
  );
  assert.deepEqual(
    await updateUserRole(store, "clerk-absent-user", "viewer"),
    { status: "user-not-found" },
  );
  assert.equal(store.users.get("clerk-target-user")?.roleId, 3);
});

test("default role seeding is repeatable and preserves custom roles and assignments", async () => {
  const roles = new Map<number, Role>([
    [80, { id: 80, name: "auditor", description: "Custom role" }],
    [3, { id: 3, name: "viewer", description: "Existing viewer" }],
  ]);
  const assignments = new Map([["clerk-custom-user", 80]]);
  const beforeCustomRole = { ...roles.get(80)! };

  const repository = {
    async insertDefaultsIfMissing(defaults: readonly Role[]) {
      for (const role of defaults) {
        const conflict = [...roles.values()].some(
          (existing) =>
            existing.id === role.id || existing.name === role.name,
        );
        if (!conflict) roles.set(role.id, { ...role });
      }
    },
    async listRoles() {
      return [...roles.values()];
    },
  };

  const first = await seedDefaultRoles(repository);
  const second = await seedDefaultRoles(repository);

  for (const requiredRole of DEFAULT_ROLES) {
    assert.ok(first.some((role) => role.name === requiredRole.name));
    assert.ok(second.some((role) => role.name === requiredRole.name));
  }
  assert.deepEqual(roles.get(80), beforeCustomRole);
  assert.deepEqual([...assignments], [["clerk-custom-user", 80]]);
  assert.equal(roles.get(3)?.description, "Existing viewer");
});

test("role seeding fails fast when an ID conflict prevents a required role from being added", async () => {
  const roles = new Map<number, Role>([
    [3, { id: 3, name: "legacy-viewer", description: "Legacy assignment" }],
    [88, { id: 88, name: "viewer", description: "Viewer with unexpected ID" }],
  ]);
  const repository = {
    async insertDefaultsIfMissing(defaults: readonly Role[]) {
      for (const role of defaults) {
        if (
          ![...roles.values()].some(
            (existing) =>
              existing.id === role.id || existing.name === role.name,
          )
        ) {
          roles.set(role.id, { ...role });
        }
      }
    },
    async listRoles() {
      return [...roles.values()];
    },
  };

  await assert.rejects(seedDefaultRoles(repository), /viewer/);
  assert.equal(roles.get(3)?.name, "legacy-viewer");
  assert.equal(roles.get(88)?.name, "viewer");
});

const databaseUrl = process.env.DATABASE_URL;

test(
  "development database enforces role constraints and seed operations preserve assignments",
  { skip: !databaseUrl },
  async () => {
    const databaseEntry = import.meta.resolve("@workspace/db");
    const requireFromDatabasePackage = createRequire(databaseEntry);
    const { Client } = requireFromDatabasePackage("pg") as {
      Client: new (options: { connectionString: string }) => any;
    };
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();

    try {
      await client.query("BEGIN");

      const rolesBefore = await client.query(
        "SELECT id, name, description FROM roles ORDER BY id",
      );
      const assignmentsBefore = await client.query(
        "SELECT id, role_id FROM users ORDER BY id",
      );
      const uniqueConstraint = await client.query(
        `SELECT conname FROM pg_constraint
         WHERE conrelid = 'roles'::regclass
           AND contype = 'u'
           AND conname = 'roles_name_key'`,
      );
      assert.equal(uniqueConstraint.rowCount, 1);

      async function assertConstraintRejects(
        savepoint: string,
        values: [string, string, number | null],
        expectedCode: string,
      ) {
        await client.query(`SAVEPOINT ${savepoint}`);
        try {
          await assert.rejects(
            client.query(
              "INSERT INTO users (id, email, role_id) VALUES ($1, $2, $3)",
              values,
            ),
            (error: unknown) =>
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              error.code === expectedCode,
          );
        } finally {
          await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        }
      }

      const testId = `role-safety-${randomUUID()}`;
      await assertConstraintRejects(
        "missing_role",
        [`${testId}-null`, `${testId}-null@example.invalid`, null],
        "23502",
      );
      await assertConstraintRejects(
        "unknown_role",
        [`${testId}-orphan`, `${testId}-orphan@example.invalid`, -2147483648],
        "23503",
      );

      const repository = {
        async insertDefaultsIfMissing(defaults: readonly Role[]) {
          for (const role of defaults) {
            await client.query(
              `INSERT INTO roles (id, name, description)
               VALUES ($1, $2, $3)
               ON CONFLICT DO NOTHING`,
              [role.id, role.name, role.description],
            );
          }
        },
        async listRoles() {
          const result = await client.query(
            "SELECT id, name, description FROM roles ORDER BY id",
          );
          return result.rows as Role[];
        },
      };

      const seededRoles = await seedDefaultRoles(repository);
      const rolesAfter = await client.query(
        "SELECT id, name, description FROM roles ORDER BY id",
      );
      const assignmentsAfter = await client.query(
        "SELECT id, role_id FROM users ORDER BY id",
      );

      for (const requiredRole of DEFAULT_ROLES) {
        assert.ok(seededRoles.some((role) => role.name === requiredRole.name));
      }
      for (const role of rolesBefore.rows as Role[]) {
        assert.deepEqual(
          rolesAfter.rows.find((after: Role) => after.id === role.id),
          role,
        );
      }
      assert.deepEqual(assignmentsAfter.rows, assignmentsBefore.rows);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  },
);