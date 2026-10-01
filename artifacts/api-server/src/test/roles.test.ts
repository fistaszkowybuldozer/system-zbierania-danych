import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Request, Response } from "express";
import { eq, not } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { rolesTable, usersTable } from "@workspace/db/schema";
import { seedDefaultRoles } from "../lib/role-seeding";
import { createRequireAuth } from "../middlewares/auth";
import { updateUserRole } from "../routes/users";

test("startup role seeding, first login, role updates, and database constraints", async () => {
  const rollback = new Error("rollback role regression test transaction");

  await assert.rejects(
    db.transaction(async (tx) => {
      const existingRoles = await tx
        .select()
        .from(rolesTable)
        .orderBy(rolesTable.id);
      const existingAssignments = await tx
        .select({ id: usersTable.id, roleId: usersTable.roleId })
        .from(usersTable)
        .orderBy(usersTable.id);

      const seededRoles = await seedDefaultRoles({
        async insertDefaultsIfMissing(defaultRoles) {
          await tx
            .insert(rolesTable)
            .values([...defaultRoles])
            .onConflictDoNothing();
        },
        async listRoles() {
          return tx
            .select({
              id: rolesTable.id,
              name: rolesTable.name,
              description: rolesTable.description,
            })
            .from(rolesTable);
        },
      });
      const seededRoleNames = new Set(seededRoles.map((role) => role.name));
      assert.deepEqual([...seededRoleNames].sort(), [
        "administrator",
        "operator",
        "viewer",
      ]);
      assert.deepEqual(
        await tx.select().from(rolesTable).orderBy(rolesTable.id),
        existingRoles,
        "startup seeding must not rewrite existing role rows",
      );

      const userId = `role-regression-${randomUUID()}`;
      const fakeAuth = {
        userId,
        sessionClaims: { email: `${userId}@example.test` },
      };
      const request = {} as Request;
      const responseState: {
        statusCode?: number;
        body?: unknown;
      } = {};
      const response = {
        status(statusCode: number) {
          responseState.statusCode = statusCode;
          return this;
        },
        json(body: unknown) {
          responseState.body = body;
          return this;
        },
      } as Response;
      let nextCalled = false;

      await createRequireAuth({
        database: tx,
        readAuth: (() => fakeAuth) as never,
      })(request, response, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true, "a valid first login should continue");
      assert.equal(request.userId, userId);
      assert.equal(request.userRole, "viewer");
      assert.equal(responseState.statusCode, undefined);

      const [createdUser] = await tx
        .select({
          id: usersTable.id,
          roleId: usersTable.roleId,
          roleName: rolesTable.name,
        })
        .from(usersTable)
        .innerJoin(rolesTable, eq(usersTable.roleId, rolesTable.id))
        .where(eq(usersTable.id, userId))
        .limit(1);
      assert.equal(createdUser?.roleName, "viewer");

      for (const role of ["administrator", "operator", "viewer"] as const) {
        const result = await updateUserRole(userId, { role }, tx);
        assert.equal(result.status, 200);
        if (result.status === 200) {
          assert.equal(result.body.role, role);
        }
      }

      const invalidUpdate = await updateUserRole(
        userId,
        { role: "superuser" },
        tx,
      );
      assert.deepEqual(invalidUpdate, {
        status: 400,
        body: { error: "Invalid role" },
      });
      const [afterInvalidUpdate] = await tx
        .select({ roleName: rolesTable.name })
        .from(usersTable)
        .innerJoin(rolesTable, eq(usersTable.roleId, rolesTable.id))
        .where(eq(usersTable.id, userId))
        .limit(1);
      assert.equal(
        afterInvalidUpdate?.roleName,
        "viewer",
        "an unknown role must not alter the current assignment",
      );

      const constraintClient = await pool.connect();
      try {
        await constraintClient.query("BEGIN");
        const expectConstraintViolation = async (
          savepointName: string,
          statement: string,
          parameters: unknown[],
          expectedCode: string,
        ) => {
          await constraintClient.query(`SAVEPOINT ${savepointName}`);
          let caughtError: { code?: string } | undefined;
          try {
            await constraintClient.query(statement, parameters);
          } catch (error) {
            caughtError = error as { code?: string };
          }
          await constraintClient.query(
            `ROLLBACK TO SAVEPOINT ${savepointName}`,
          );
          assert.equal(caughtError?.code, expectedCode);
        };

        await expectConstraintViolation(
          "role_missing_constraint",
          "INSERT INTO users (id, email, role_id) VALUES ($1, $2, NULL)",
          [`${userId}-missing-role`, `${userId}-missing-role@example.test`],
          "23502",
        );
        await expectConstraintViolation(
          "role_foreign_key_constraint",
          "INSERT INTO users (id, email, role_id) VALUES ($1, $2, $3)",
          [
            `${userId}-unknown-role`,
            `${userId}-unknown-role@example.test`,
            -2147483648,
          ],
          "23503",
        );
      } finally {
        await constraintClient.query("ROLLBACK");
        constraintClient.release();
      }

      const assignmentsAfterSeeding = await tx
        .select({ id: usersTable.id, roleId: usersTable.roleId })
        .from(usersTable)
        .where(not(eq(usersTable.id, userId)))
        .orderBy(usersTable.id);
      assert.deepEqual(
        assignmentsAfterSeeding,
        existingAssignments,
        "seeding must preserve every pre-existing user role assignment",
      );

      throw rollback;
    }),
    (error) => error === rollback,
  );
});
