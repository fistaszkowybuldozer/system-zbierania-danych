import { db } from "@workspace/db";
import {
  entityHistoryTable,
  rolesTable,
  tagsTable,
  reportDefinitionsTable,
  workspacesTable,
  workspaceMembersTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, inArray, sql } from "drizzle-orm";
import { diffEntityHistoryChanges } from "./lib/entity-history";
import { logger } from "./lib/logger";
import { seedDefaultRoles } from "./lib/role-seeding";
import { verifyWorkspaceSecurity } from "./lib/workspace-security";

const DEFAULT_TAGS = [
  { name: "Faktura", color: "#EF4444" },
  { name: "Zamówienie", color: "#F97316" },
  { name: "Raport", color: "#3B82F6" },
  { name: "Projekt", color: "#8B5CF6" },
  { name: "Klient", color: "#10B981" },
];

const DEFAULT_REPORTS = [
  {
    name: "count_by_tag",
    description: "Liczba rekordów pogrupowana według tagu",
    queryConfig: { type: "count_by_tag" } as Record<string, unknown>,
  },
  {
    name: "count_by_source",
    description: "Liczba rekordów pogrupowana według źródła",
    queryConfig: { type: "count_by_source" } as Record<string, unknown>,
  },
  {
    name: "count_by_month",
    description: "Liczba rekordów pogrupowana według miesiąca",
    queryConfig: { type: "count_by_month" } as Record<string, unknown>,
  },
];

/**
 * Ensures required seed data exists in the database.
 * This runs on every server start and records history only for newly inserted
 * default tags and report definitions.
 * If any required role is missing, the server exits with a 1 because auth
 * would be broken.
 */
export async function bootstrap(): Promise<void> {
  logger.info("Running database bootstrap...");
  await verifyWorkspaceSecurity();

  // 1. Seed roles — critical for auth to work
  let roles;
  try {
    roles = await seedDefaultRoles({
      async insertDefaultsIfMissing(defaultRoles) {
        await db
          .insert(rolesTable)
          .values([...defaultRoles])
          .onConflictDoNothing();
      },
      async listRoles() {
        return db
          .select({
            id: rolesTable.id,
            name: rolesTable.name,
            description: rolesTable.description,
          })
          .from(rolesTable);
      },
    });
  } catch (err) {
    logger.error(
      { err },
      "FATAL: required roles are missing — cannot start server safely",
    );
    process.exit(1);
    return;
  }
  logger.info({ count: roles.length }, "Roles verified");
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(7264387102092)`);
    const created = await tx.insert(workspacesTable).values({ id: 1, name: "Przestrzeń domyślna" })
      .onConflictDoNothing().returning();
    if (created.length) {
      const legacyUsers = await tx.select({
        userId: usersTable.id, role: rolesTable.name,
        notificationsReadAt: usersTable.notificationsReadAt,
        notificationsOnCreated: usersTable.notificationsOnCreated,
        notificationsOnUpdated: usersTable.notificationsOnUpdated,
        notificationsOnDeleted: usersTable.notificationsOnDeleted,
        notificationsTagIds: usersTable.notificationsTagIds,
      }).from(usersTable).innerJoin(rolesTable, eq(usersTable.roleId, rolesTable.id));
      if (legacyUsers.length) await tx.insert(workspaceMembersTable).values(legacyUsers.map((u) => ({
        ...u, workspaceId: 1, role: u.role as "administrator" | "operator" | "viewer",
      })));
      await tx.execute(sql`SELECT setval(pg_get_serial_sequence('workspaces','id'), greatest(1,(SELECT max(id) FROM workspaces)))`);
    }
    // Backfill legacy pending/final jobs without changing their retained results.
    await tx.execute(sql`UPDATE bulk_tag_jobs j SET record_ids=ARRAY(
      SELECT record_id FROM bulk_tag_job_records r WHERE r.job_id=j.id ORDER BY record_id
    ) WHERE cardinality(j.record_ids)=0 AND j.target_count>0`);
  });

  // 2. Seed default tags and report definitions, auditing only new rows.
  await db.transaction(async (tx) => {
    // The definitions table has no unique name constraint; serialize this
    // check-and-insert block across server instances to keep seeding idempotent.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(7264387102091)`);

    const createdTags = await tx
      .insert(tagsTable)
      .values(DEFAULT_TAGS)
      .onConflictDoNothing()
      .returning();
    for (const tag of createdTags) {
      await tx.insert(entityHistoryTable).values({
        entityType: "tag",
        entityId: tag.id,
        entityName: tag.name,
        action: "created",
        changes: diffEntityHistoryChanges({}, tag, ["name", "color"]),
        userId: null,
        actorName: "System",
      });
    }

    const existingReportNames = new Set(
      (
        await tx
          .select({ name: reportDefinitionsTable.name })
          .from(reportDefinitionsTable)
          .where(
            inArray(
              reportDefinitionsTable.name,
              DEFAULT_REPORTS.map((report) => report.name),
            ),
          )
      ).map((report) => report.name),
    );
    const newReportDefinitions = DEFAULT_REPORTS.filter(
      (report) => !existingReportNames.has(report.name),
    );
    if (newReportDefinitions.length > 0) {
      const createdReports = await tx
        .insert(reportDefinitionsTable)
        .values(newReportDefinitions)
        .returning();
      for (const report of createdReports) {
        await tx.insert(entityHistoryTable).values({
          entityType: "report_definition",
          entityId: report.id,
          entityName: report.name,
          action: "created",
          changes: diffEntityHistoryChanges({}, report, [
            "name",
            "description",
            "queryConfig",
          ]),
          userId: null,
          actorName: "System",
        });
      }
    }
  });

  logger.info("Bootstrap complete");
}
