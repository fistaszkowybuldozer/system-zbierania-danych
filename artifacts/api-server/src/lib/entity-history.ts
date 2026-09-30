import { and, desc, eq, sql } from "drizzle-orm";
import {
  db,
  type AuditedEntityType,
  type EntityHistoryChanges,
  type EntityHistoryField,
  entityHistoryTable,
  usersTable,
} from "@workspace/db";

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, normalizeJson(entry)]),
    );
  }
  return value;
}

function auditValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(normalizeJson(value), null, 2) ?? String(value);
}

export function diffEntityHistoryChanges(
  before: object,
  after: object,
  fields: readonly EntityHistoryField[],
): EntityHistoryChanges | null {
  const previous = before as Record<string, unknown>;
  const next = after as Record<string, unknown>;
  const changes: EntityHistoryChanges = {};

  for (const field of fields) {
    const from = auditValue(previous[field]);
    const to = auditValue(next[field]);
    if (from !== to) changes[field] = { from, to };
  }

  return Object.keys(changes).length > 0 ? changes : null;
}

export async function getAuditActorName(userId: string | undefined) {
  if (!userId) return "Użytkownik";
  const [user] = await db
    .select({
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  return (
    [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() ||
    user?.email ||
    "Użytkownik"
  );
}

export async function listEntityHistory(
  entityType: AuditedEntityType,
  entityId: number | undefined,
  limit: number,
  offset: number,
) {
  const conditions = [eq(entityHistoryTable.entityType, entityType)];
  if (entityId !== undefined) {
    conditions.push(eq(entityHistoryTable.entityId, entityId));
  }

  const where = and(...conditions);
  const [countResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(entityHistoryTable)
    .where(where);
  const entries = await db
    .select({
      id: entityHistoryTable.id,
      entityType: entityHistoryTable.entityType,
      entityId: entityHistoryTable.entityId,
      entityName: entityHistoryTable.entityName,
      action: entityHistoryTable.action,
      changes: entityHistoryTable.changes,
      createdAt: entityHistoryTable.createdAt,
      actorName: entityHistoryTable.actorName,
    })
    .from(entityHistoryTable)
    .where(where)
    .orderBy(desc(entityHistoryTable.createdAt), desc(entityHistoryTable.id))
    .limit(limit)
    .offset(offset);

  return {
    entries,
    total: countResult?.count ?? 0,
    limit,
    offset,
  };
}