import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgPolicy,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { workspaceColumn } from "./workspace-column";
import { workspaceRuntimeRole } from "./workspace-policies";
import { casesTable } from "./cases";

const uid = "nullif(current_setting('app.user_id',true),'')";
const wid = "nullif(current_setting('app.workspace_id',true),'')::integer";
const hasMembership = (table: string) =>
  `EXISTS (SELECT 1 FROM public.workspace_members wm WHERE wm.workspace_id=${table}.workspace_id AND wm.user_id=${uid})`;
const caseVisible = (table: string) =>
  `${table}.entity_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.cases c WHERE c.workspace_id=${table}.workspace_id AND c.id=${table}.entity_id)`;
const recordVisible = (table: string) =>
  `${table}.entity_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.records r WHERE r.workspace_id=${table}.workspace_id AND r.id=${table}.entity_id AND ${recordAccess(`r.id`)})`;
const recordAccess = (recordId: string) => `(
  (SELECT role FROM public.workspace_members WHERE workspace_id=${wid} AND user_id=${uid}) = 'administrator'
  OR NOT EXISTS (
    SELECT 1 FROM public.workspace_access_rules ar
    WHERE ar.workspace_id=${wid}
      AND ((ar.target_type='record' AND ar.target_id=${recordId})
        OR (ar.target_type='collection' AND ${recordId}=ANY(ar.record_ids)))
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(ar.grants) g
        WHERE ((g->>'kind'='user' AND g->>'id'=${uid})
          OR (g->>'kind'='group' AND EXISTS (
            SELECT 1 FROM public.workspace_groups wg
            WHERE wg.workspace_id=${wid} AND wg.id::text=g->>'id'
              AND ${uid}=ANY(wg.user_ids))))
      )
  )
)`;
const discussionTarget = (table: string) =>
  `((${table}.entity_type='case' AND ${caseVisible(table)})
    OR (${table}.entity_type='record' AND ${recordVisible(table)}))`;

export const discussionCommentsTable = pgTable(
  "discussion_comments",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    entityType: text("entity_type").$type<"case" | "record">().notNull(),
    entityId: integer("entity_id").notNull(),
    parentId: integer("parent_id"),
    authorId: text("author_id").references(() => usersTable.id, { onDelete: "set null" }),
    content: text("content").notNull(),
    clientRequestId: uuid("client_request_id").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => {
    const target = discussionTarget("discussion_comments");
    const visible = `discussion_comments.workspace_id=${wid} AND ${hasMembership("discussion_comments")} AND ${target}`;
    const write = `${visible} AND discussion_comments.author_id=${uid}`;
    return [
      check("discussion_comments_entity_type", sql`${t.entityType} IN ('case','record')`),
      unique("discussion_comments_workspace_id_unique").on(t.workspaceId, t.id),
      unique("discussion_comments_request_unique").on(t.workspaceId, t.authorId, t.clientRequestId),
      foreignKey({ columns: [t.workspaceId, t.parentId], foreignColumns: [t.workspaceId, t.id] }),
      index("discussion_comments_target_created_idx").on(t.workspaceId, t.entityType, t.entityId, t.createdAt, t.id),
      pgPolicy("discussion_comments_read", { for: "select", to: workspaceRuntimeRole, using: sql.raw(visible) }),
      pgPolicy("discussion_comments_insert", { for: "insert", to: workspaceRuntimeRole, withCheck: sql.raw(`discussion_comments.workspace_id=${wid} AND ${hasMembership("discussion_comments")} AND ${target}`) }),
      pgPolicy("discussion_comments_update", { for: "update", to: workspaceRuntimeRole, using: sql.raw(write), withCheck: sql.raw(write) }),
    ];
  },
).enableRLS();

export const discussionCommentHistoryTable = pgTable(
  "discussion_comment_history",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    commentId: integer("comment_id").notNull(),
    action: text("action").$type<"edited" | "deleted">().notNull(),
    previousContent: text("previous_content").notNull(),
    newContent: text("new_content"),
    actorId: text("actor_id").references(() => usersTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.commentId], foreignColumns: [discussionCommentsTable.workspaceId, discussionCommentsTable.id] }),
    index("discussion_comment_history_comment_idx").on(t.workspaceId, t.commentId, t.createdAt),
    pgPolicy("discussion_comment_history_read", {
      for: "select",
      to: workspaceRuntimeRole,
      using: sql.raw(`discussion_comment_history.workspace_id=${wid} AND EXISTS (
        SELECT 1 FROM public.discussion_comments dc WHERE dc.workspace_id=discussion_comment_history.workspace_id
          AND dc.id=discussion_comment_history.comment_id AND ${discussionTarget("dc")}
          AND ${hasMembership("dc")}
      )`),
    }),
    pgPolicy("discussion_comment_history_insert", {
      for: "insert",
      to: workspaceRuntimeRole,
      withCheck: sql.raw(`discussion_comment_history.workspace_id=${wid} AND discussion_comment_history.actor_id=${uid}
        AND EXISTS (SELECT 1 FROM public.discussion_comments dc WHERE dc.workspace_id=discussion_comment_history.workspace_id
          AND dc.id=discussion_comment_history.comment_id AND dc.author_id=${uid} AND ${discussionTarget("dc")})`),
    }),
  ],
).enableRLS();

export const discussionMentionsTable = pgTable(
  "discussion_mentions",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    commentId: integer("comment_id").notNull(),
    recipientId: text("recipient_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    pushDispatchedAt: timestamp("push_dispatched_at", { withTimezone: true }),
  },
  (t) => [
    unique("discussion_mentions_comment_recipient_unique").on(t.workspaceId, t.commentId, t.recipientId),
    foreignKey({ columns: [t.workspaceId, t.commentId], foreignColumns: [discussionCommentsTable.workspaceId, discussionCommentsTable.id] }),
    index("discussion_mentions_recipient_created_idx").on(t.workspaceId, t.recipientId, t.createdAt),
    pgPolicy("discussion_mentions_read", {
      for: "select",
      to: workspaceRuntimeRole,
      using: sql.raw(`discussion_mentions.workspace_id=${wid} AND discussion_mentions.recipient_id=${uid}
        AND EXISTS (SELECT 1 FROM public.discussion_comments dc WHERE dc.workspace_id=discussion_mentions.workspace_id
          AND dc.id=discussion_mentions.comment_id AND dc.deleted_at IS NULL
          AND ${discussionTarget("dc")} AND ${hasMembership("dc")})`),
    }),
    pgPolicy("discussion_mentions_insert", {
      for: "insert",
      to: workspaceRuntimeRole,
      withCheck: sql.raw(`discussion_mentions.workspace_id=${wid}
        AND EXISTS (SELECT 1 FROM public.workspace_members author_member
          WHERE author_member.workspace_id=discussion_mentions.workspace_id AND author_member.user_id=${uid})
        AND EXISTS (SELECT 1 FROM public.workspace_members recipient_member
          WHERE recipient_member.workspace_id=discussion_mentions.workspace_id
            AND recipient_member.user_id=discussion_mentions.recipient_id)
        AND EXISTS (SELECT 1 FROM public.discussion_comments dc
          WHERE dc.workspace_id=discussion_mentions.workspace_id
            AND dc.id=discussion_mentions.comment_id AND dc.author_id=${uid})`),
    }),
  ],
).enableRLS();

export const caseWorkingNotesTable = pgTable(
  "case_working_notes",
  {
    workspaceId: workspaceColumn(),
    caseId: integer("case_id").notNull(),
    content: text("content").notNull().default(""),
    version: integer("version").notNull().default(1),
    updatedBy: text("updated_by").references(() => usersTable.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("case_working_notes_case_unique").on(t.workspaceId, t.caseId),
    foreignKey({ columns: [t.workspaceId, t.caseId], foreignColumns: [casesTable.workspaceId, casesTable.id] }).onDelete("cascade"),
    pgPolicy("case_working_notes_read", {
      for: "select",
      to: workspaceRuntimeRole,
      using: sql.raw(`case_working_notes.workspace_id=${wid} AND EXISTS (SELECT 1 FROM public.cases c
        WHERE c.workspace_id=case_working_notes.workspace_id AND c.id=case_working_notes.case_id)
        AND ${hasMembership("case_working_notes")}`),
    }),
    pgPolicy("case_working_notes_insert", {
      for: "insert",
      to: workspaceRuntimeRole,
      withCheck: sql.raw(`case_working_notes.workspace_id=${wid} AND case_working_notes.updated_by=${uid}
        AND EXISTS (SELECT 1 FROM public.cases c WHERE c.workspace_id=case_working_notes.workspace_id AND c.id=case_working_notes.case_id)
        AND ${hasMembership("case_working_notes")}`),
    }),
    pgPolicy("case_working_notes_update", {
      for: "update",
      to: workspaceRuntimeRole,
      using: sql.raw(`case_working_notes.workspace_id=${wid} AND EXISTS (SELECT 1 FROM public.cases c
        WHERE c.workspace_id=case_working_notes.workspace_id AND c.id=case_working_notes.case_id) AND ${hasMembership("case_working_notes")}`),
      withCheck: sql.raw(`case_working_notes.workspace_id=${wid} AND case_working_notes.updated_by=${uid}
        AND EXISTS (SELECT 1 FROM public.cases c WHERE c.workspace_id=case_working_notes.workspace_id AND c.id=case_working_notes.case_id)
        AND ${hasMembership("case_working_notes")}`),
    }),
  ],
).enableRLS();

export const caseWorkingNoteHistoryTable = pgTable(
  "case_working_note_history",
  {
    workspaceId: workspaceColumn(),
    id: serial("id").primaryKey(),
    caseId: integer("case_id").notNull(),
    version: integer("version").notNull(),
    content: text("content").notNull(),
    actorId: text("actor_id").references(() => usersTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.caseId], foreignColumns: [casesTable.workspaceId, casesTable.id] }).onDelete("cascade"),
    index("case_working_note_history_case_idx").on(t.workspaceId, t.caseId, t.version),
    pgPolicy("case_working_note_history_read", {
      for: "select",
      to: workspaceRuntimeRole,
      using: sql.raw(`case_working_note_history.workspace_id=${wid} AND EXISTS (SELECT 1 FROM public.cases c
        WHERE c.workspace_id=case_working_note_history.workspace_id AND c.id=case_working_note_history.case_id)
        AND ${hasMembership("case_working_note_history")}`),
    }),
    pgPolicy("case_working_note_history_insert", {
      for: "insert",
      to: workspaceRuntimeRole,
      withCheck: sql.raw(`case_working_note_history.workspace_id=${wid} AND case_working_note_history.actor_id=${uid}
        AND EXISTS (SELECT 1 FROM public.cases c WHERE c.workspace_id=case_working_note_history.workspace_id AND c.id=case_working_note_history.case_id)
        AND ${hasMembership("case_working_note_history")}`),
    }),
  ],
).enableRLS();
