import { db } from "@workspace/db";
import { rolesTable, tagsTable, reportDefinitionsTable } from "@workspace/db/schema";
import { logger } from "./lib/logger";

const DEFAULT_ROLES = [
  { id: 1, name: "administrator", description: "Full access including user management" },
  { id: 2, name: "operator", description: "Can create and edit records and tags" },
  { id: 3, name: "viewer", description: "Read-only access" },
] as const;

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
 * This runs on every server start — all inserts are idempotent (ON CONFLICT DO NOTHING).
 * If the roles table is empty, the server exits with a 1 because auth would be broken.
 */
export async function bootstrap(): Promise<void> {
  logger.info("Running database bootstrap...");

  // 1. Seed roles — critical for auth to work
  await db
    .insert(rolesTable)
    .values(DEFAULT_ROLES.map((r) => ({ id: r.id, name: r.name, description: r.description })))
    .onConflictDoNothing();

  // Verify roles seeded — fail fast if still missing
  const roles = await db.select().from(rolesTable);
  if (roles.length === 0) {
    logger.error("FATAL: roles table is empty after seed — cannot start server safely");
    process.exit(1);
  }
  logger.info({ count: roles.length }, "Roles verified");

  // 2. Seed default tags
  await db.insert(tagsTable).values(DEFAULT_TAGS).onConflictDoNothing();

  // 3. Seed default report definitions
  await db.insert(reportDefinitionsTable).values(DEFAULT_REPORTS).onConflictDoNothing();

  logger.info("Bootstrap complete");
}
