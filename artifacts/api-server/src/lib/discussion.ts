import { and, asc, desc, eq, ilike, inArray, sql } from "drizzle-orm";
import {
  db,
  runInWorkspace,
  workspaceContext,
  discussionCommentsTable,
  discussionCommentHistoryTable,
  discussionMentionsTable,
  caseWorkingNotesTable,
  caseWorkingNoteHistoryTable,
  casesTable,
  recordsTable,
  usersTable,
  workspaceMembersTable,
  pushDevicesTable,
  recordPermissionSql,
} from "@workspace/db";
import { logger } from "./logger";

type EntityType = "case" | "record";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class DiscussionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const fail = (status: number, message: string): never => {
  throw new DiscussionError(status, message);
};
const workspaceId = () => {
  const value = workspaceContext.getStore()?.workspaceId;
  if (!value) throw new Error("Workspace context required");
  return value;
};
const userId = () => {
  const value = workspaceContext.getStore()?.userId;
  if (!value) throw new Error("Workspace context required");
  return value;
};
const targetClause = (entityType: EntityType, entityId: number) =>
  and(
    entityType === "case"
      ? eq(casesTable.id, entityId)
      : and(eq(recordsTable.id, entityId), sql.raw(recordPermissionSql('"records".id'))),
  );

export async function ensureDiscussionTarget(
  executor: Pick<typeof db, "select"> | Tx,
  entityType: EntityType,
  entityId: number,
) {
  const [target] = entityType === "case"
    ? await executor.select({ id: casesTable.id, title: casesTable.subject })
        .from(casesTable).where(eq(casesTable.id, entityId)).limit(1)
    : await executor.select({ id: recordsTable.id, title: recordsTable.title })
        .from(recordsTable).where(targetClause("record", entityId)).limit(1);
  if (!target) fail(404, "Kontekst dyskusji jest niedostępny.");
  return target;
}

const displayName = (user: { firstName: string | null; lastName: string | null; email: string } | undefined) =>
  [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "Użytkownik";

export async function listMentionCandidates(
  entityType: EntityType,
  entityId: number,
  query: string,
) {
  await ensureDiscussionTarget(db, entityType, entityId);
  const workspace = workspaceId();
  const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const candidates = await db
    .select({
      userId: workspaceMembersTable.userId,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
    })
    .from(workspaceMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, workspaceMembersTable.userId))
    .where(and(
      eq(workspaceMembersTable.workspaceId, workspace),
      sql`${workspaceMembersTable.userId} <> ${userId()}`,
      sql`(${usersTable.firstName} ILIKE ${term} ESCAPE '\\'
        OR ${usersTable.lastName} ILIKE ${term} ESCAPE '\\'
        OR ${usersTable.email} ILIKE ${term} ESCAPE '\\')`,
    ))
    .orderBy(asc(usersTable.firstName), asc(usersTable.lastName), asc(usersTable.email))
    .limit(30);

  if (entityType === "case") {
    return candidates.slice(0, 10).map((candidate) => ({
      userId: candidate.userId,
      displayName: displayName(candidate),
    }));
  }

  const allowed = [];
  for (const candidate of candidates) {
    const visible = await runInWorkspace(
      { userId: candidate.userId, workspaceId: workspace },
      () => db.select({ id: recordsTable.id }).from(recordsTable)
        .where(targetClause("record", entityId)).limit(1),
    );
    if (visible.length) {
      allowed.push({
        userId: candidate.userId,
        displayName: displayName(candidate),
      });
      if (allowed.length === 10) break;
    }
  }
  return allowed;
}

async function serializeComment(comment: typeof discussionCommentsTable.$inferSelect) {
  const [author] = comment.authorId
    ? await db.select({
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
        email: usersTable.email,
      }).from(usersTable).where(eq(usersTable.id, comment.authorId)).limit(1)
    : [];
  return {
    ...comment,
    authorName: displayName(author),
    content: comment.deletedAt ? "Ta wypowiedź została usunięta." : comment.content,
    canEdit: !comment.deletedAt && comment.authorId === userId(),
  };
}

export async function listDiscussion(
  entityType: EntityType,
  entityId: number,
  limit: number,
  offset: number,
) {
  await ensureDiscussionTarget(db, entityType, entityId);
  const where = and(
    eq(discussionCommentsTable.entityType, entityType),
    eq(discussionCommentsTable.entityId, entityId),
  );
  const [[count], rows] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(discussionCommentsTable).where(where),
    db.select().from(discussionCommentsTable).where(where)
      .orderBy(desc(discussionCommentsTable.createdAt), desc(discussionCommentsTable.id))
      .limit(limit).offset(offset),
  ]);
  return {
    entries: await Promise.all(rows.map(serializeComment)),
    total: count?.count ?? 0,
    limit,
    offset,
  };
}

export async function createDiscussionComment(input: {
  entityType: EntityType;
  entityId: number;
  content: string;
  parentId: number | null;
  clientRequestId: string;
  mentionedUserIds: string[];
}) {
  const actorId = userId();
  const workspace = workspaceId();
  const result = await db.transaction(async (tx) => {
    await ensureDiscussionTarget(tx, input.entityType, input.entityId);
    const [previous] = await tx.select().from(discussionCommentsTable).where(and(
      eq(discussionCommentsTable.workspaceId, workspace),
      eq(discussionCommentsTable.authorId, actorId),
      eq(discussionCommentsTable.clientRequestId, input.clientRequestId),
    )).limit(1);
    if (previous) return { comment: previous, created: false };

    if (input.parentId !== null) {
      const [parent] = await tx.select().from(discussionCommentsTable).where(and(
        eq(discussionCommentsTable.id, input.parentId),
        eq(discussionCommentsTable.entityType, input.entityType),
        eq(discussionCommentsTable.entityId, input.entityId),
      )).limit(1);
      if (!parent || parent.deletedAt || parent.parentId !== null) {
        fail(404, "Wpis, do którego odpowiadasz, jest niedostępny.");
      }
    }

    const candidates = input.mentionedUserIds.length
      ? await listMentionCandidatesForIds(tx, input.entityType, input.entityId, input.mentionedUserIds)
      : [];
    if (candidates.length !== input.mentionedUserIds.length ||
        candidates.some((candidate) => !input.content.includes(`@${displayName(candidate)}`))) {
      fail(400, "Jedna z oznaczonych osób nie ma dostępu do tego kontekstu.");
    }

    const [inserted] = await tx.insert(discussionCommentsTable).values({
      workspaceId: workspace,
      entityType: input.entityType,
      entityId: input.entityId,
      parentId: input.parentId,
      authorId: actorId,
      content: input.content.trim(),
      clientRequestId: input.clientRequestId,
    }).onConflictDoNothing({
      target: [
        discussionCommentsTable.workspaceId,
        discussionCommentsTable.authorId,
        discussionCommentsTable.clientRequestId,
      ],
    }).returning();

    const [comment] = inserted
      ? [inserted]
      : await tx.select().from(discussionCommentsTable).where(and(
          eq(discussionCommentsTable.workspaceId, workspace),
          eq(discussionCommentsTable.authorId, actorId),
          eq(discussionCommentsTable.clientRequestId, input.clientRequestId),
        )).limit(1);
    if (!comment) throw new Error("Idempotent discussion insert did not return a comment");
    if (!inserted) return { comment, created: false };

    if (candidates.length) {
      await tx.insert(discussionMentionsTable).values(candidates.map((candidate) => ({
          workspaceId: workspace,
          commentId: comment.id,
          recipientId: candidate.userId,
      }))).onConflictDoNothing();
    }
    return {
      comment,
      created: true,
    };
  });
  const newMentionIds = result.created
    ? await workspaceContext.exit(async () => {
        const mentions = await db.select({ id: discussionMentionsTable.id })
          .from(discussionMentionsTable)
          .where(eq(discussionMentionsTable.commentId, result.comment.id));
        return mentions.map((mention) => mention.id);
      })
    : [];
  return {
    comment: await serializeComment(result.comment),
    newMentionIds,
  };
}

async function listMentionCandidatesForIds(
  tx: Tx,
  entityType: EntityType,
  entityId: number,
  ids: string[],
) {
  const workspace = workspaceId();
  const members = await tx.select({
    userId: workspaceMembersTable.userId,
    firstName: usersTable.firstName,
    lastName: usersTable.lastName,
    email: usersTable.email,
  }).from(workspaceMembersTable)
    .innerJoin(usersTable, eq(usersTable.id, workspaceMembersTable.userId))
    .where(and(eq(workspaceMembersTable.workspaceId, workspace), inArray(workspaceMembersTable.userId, ids)));
  const candidates = members.filter((member) => member.userId !== userId());
  if (entityType === "case") return candidates;
  const allowed = [];
  for (const member of candidates) {
    const visible = await runInWorkspace({ userId: member.userId, workspaceId: workspace }, () =>
      db.select({ id: recordsTable.id }).from(recordsTable)
        .where(targetClause("record", entityId)).limit(1),
    );
    if (visible.length) allowed.push(member);
  }
  return allowed;
}

export async function editDiscussionComment(
  commentId: number,
  expectedVersion: number,
  content: string,
) {
  const actorId = userId();
  return db.transaction(async (tx) => {
    const [comment] = await tx.select().from(discussionCommentsTable).where(and(
      eq(discussionCommentsTable.id, commentId),
      eq(discussionCommentsTable.authorId, actorId),
    )).limit(1);
    if (!comment || comment.deletedAt) fail(404, "Wypowiedź jest niedostępna.");
    if (comment.version !== expectedVersion) fail(409, "Wypowiedź zmieniła się. Odśwież dyskusję.");
    const nextContent = content.trim();
    const [updated] = await tx.update(discussionCommentsTable).set({
      content: nextContent,
      version: comment.version + 1,
      updatedAt: new Date(),
    }).where(and(
      eq(discussionCommentsTable.id, comment.id),
      eq(discussionCommentsTable.version, expectedVersion),
    )).returning();
    if (!updated) fail(409, "Wypowiedź zmieniła się. Odśwież dyskusję.");
    await tx.insert(discussionCommentHistoryTable).values({
      workspaceId: comment.workspaceId,
      commentId: comment.id,
      action: "edited",
      previousContent: comment.content,
      newContent: nextContent,
      actorId,
    });
    return serializeComment(updated);
  });
}

export async function deleteDiscussionComment(commentId: number, expectedVersion: number) {
  const actorId = userId();
  return db.transaction(async (tx) => {
    const [comment] = await tx.select().from(discussionCommentsTable).where(and(
      eq(discussionCommentsTable.id, commentId),
      eq(discussionCommentsTable.authorId, actorId),
    )).limit(1);
    if (!comment || comment.deletedAt) fail(404, "Wypowiedź jest niedostępna.");
    if (comment.version !== expectedVersion) fail(409, "Wypowiedź zmieniła się. Odśwież dyskusję.");
    const deletedAt = new Date();
    const [updated] = await tx.update(discussionCommentsTable).set({
      content: "",
      version: comment.version + 1,
      updatedAt: deletedAt,
      deletedAt,
    }).where(and(
      eq(discussionCommentsTable.id, comment.id),
      eq(discussionCommentsTable.version, expectedVersion),
    )).returning();
    if (!updated) fail(409, "Wypowiedź zmieniła się. Odśwież dyskusję.");
    await tx.insert(discussionCommentHistoryTable).values({
      workspaceId: comment.workspaceId,
      commentId: comment.id,
      action: "deleted",
      previousContent: comment.content,
      newContent: null,
      actorId,
    });
    return { success: true };
  });
}

async function getWorkingNoteResponse(caseId: number) {
  const [row] = await db.select().from(caseWorkingNotesTable)
    .where(eq(caseWorkingNotesTable.caseId, caseId)).limit(1);
  const revisions = row
    ? await db.select({
        id: caseWorkingNoteHistoryTable.id,
        version: caseWorkingNoteHistoryTable.version,
        content: caseWorkingNoteHistoryTable.content,
        actorId: caseWorkingNoteHistoryTable.actorId,
        createdAt: caseWorkingNoteHistoryTable.createdAt,
      }).from(caseWorkingNoteHistoryTable)
        .where(eq(caseWorkingNoteHistoryTable.caseId, caseId))
        .orderBy(desc(caseWorkingNoteHistoryTable.version))
        .limit(50)
    : [];
  const actorIds = [...new Set([
    ...(row?.updatedBy ? [row.updatedBy] : []),
    ...revisions.flatMap((revision) => revision.actorId ? [revision.actorId] : []),
  ])];
  const actors = actorIds.length
    ? await db.select({
        id: usersTable.id,
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
        email: usersTable.email,
      }).from(usersTable).where(inArray(usersTable.id, actorIds))
    : [];
  const names = new Map(actors.map((actor) => [actor.id, displayName(actor)]));
  return {
    note: {
      caseId,
      content: row?.content ?? "",
      version: row?.version ?? 0,
      updatedByName: row?.updatedBy ? names.get(row.updatedBy) ?? "Użytkownik" : null,
      updatedAt: row?.updatedAt ?? new Date(0),
    },
    history: revisions.map((revision) => ({
      id: revision.id,
      version: revision.version,
      content: revision.content,
      actorName: revision.actorId ? names.get(revision.actorId) ?? "Użytkownik" : "Użytkownik",
      createdAt: revision.createdAt,
    })),
  };
}

export async function readCaseWorkingNote(caseId: number) {
  await ensureDiscussionTarget(db, "case", caseId);
  return getWorkingNoteResponse(caseId);
}

export async function saveCaseWorkingNote(
  caseId: number,
  content: string,
  expectedVersion: number,
) {
  const actorId = userId();
  const workspace = workspaceId();
  await db.transaction(async (tx) => {
    await ensureDiscussionTarget(tx, "case", caseId);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(122004, hashtext(${workspace}::text || ':' || ${caseId}::text))`);
    const [current] = await tx.select().from(caseWorkingNotesTable)
      .where(eq(caseWorkingNotesTable.caseId, caseId)).limit(1);
    const actualVersion = current?.version ?? 0;
    if (actualVersion !== expectedVersion) fail(409, "Notatka zmieniła się. Odśwież historię przed zapisem.");
    const nextVersion = actualVersion + 1;
    if (current) {
      await tx.update(caseWorkingNotesTable).set({
        content,
        version: nextVersion,
        updatedBy: actorId,
        updatedAt: new Date(),
      }).where(eq(caseWorkingNotesTable.caseId, caseId));
    } else {
      await tx.insert(caseWorkingNotesTable).values({
        workspaceId: workspace,
        caseId,
        content,
        version: nextVersion,
        updatedBy: actorId,
      });
    }
    await tx.insert(caseWorkingNoteHistoryTable).values({
      workspaceId: workspace,
      caseId,
      version: nextVersion,
      content,
      actorId,
    });
  });
  return getWorkingNoteResponse(caseId);
}

export async function sendMentionPush(mentionId: number) {
  const [mention] = await workspaceContext.exit(() => db.select({
    id: discussionMentionsTable.id,
    workspaceId: discussionMentionsTable.workspaceId,
    recipientId: discussionMentionsTable.recipientId,
    entityType: discussionCommentsTable.entityType,
    entityId: discussionCommentsTable.entityId,
  }).from(discussionMentionsTable)
    .innerJoin(discussionCommentsTable, eq(discussionCommentsTable.id, discussionMentionsTable.commentId))
    .where(and(eq(discussionMentionsTable.id, mentionId), sql`${discussionMentionsTable.pushDispatchedAt} IS NULL`))
    .limit(1));
  if (!mention) return;

  const visible = await runInWorkspace(
    { userId: mention.recipientId, workspaceId: mention.workspaceId },
    () => ensureDiscussionTarget(db, mention.entityType, mention.entityId),
  ).catch(() => null);
  if (!visible) return;

  const tokens = await workspaceContext.exit(async () => {
    const [devices, [user]] = await Promise.all([
      db.select({ token: pushDevicesTable.token }).from(pushDevicesTable)
        .where(eq(pushDevicesTable.userId, mention.recipientId)),
      db.select({ token: usersTable.expoPushToken }).from(usersTable)
        .where(eq(usersTable.id, mention.recipientId)).limit(1),
    ]);
    return [...new Set([...devices.map((device) => device.token), ...(user?.token ? [user.token] : [])])];
  });
  if (tokens.length === 0) return;
  try {
    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(tokens.map((to) => ({
        to,
        title: "Wzmianka w dyskusji",
        body: "Otwórz aplikację, aby zobaczyć wzmiankę.",
        sound: "default",
        data: { screen: mention.entityType === "case" ? "case" : "record", entityId: mention.entityId },
      }))),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      logger.warn({ status: response.status, mentionId }, "Expo rejected a discussion mention");
      return;
    }
    await workspaceContext.exit(() => db.update(discussionMentionsTable)
      .set({ pushDispatchedAt: new Date() })
      .where(eq(discussionMentionsTable.id, mentionId)));
  } catch (error) {
    logger.warn({ err: error, mentionId }, "Could not dispatch discussion mention");
  }
}

export function dispatchMentionPushes(mentionIds: number[]) {
  for (const id of mentionIds) {
    void sendMentionPush(id).catch((error) => {
      logger.warn({ err: error, mentionId: id }, "Could not prepare discussion mention");
    });
  }
}
