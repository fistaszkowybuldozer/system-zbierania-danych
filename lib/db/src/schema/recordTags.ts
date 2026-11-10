import { pgTable, integer, primaryKey } from "drizzle-orm/pg-core";
import { recordsTable } from "./records";
import { tagsTable } from "./tags";
import { linkPolicies } from "./workspace-policies";

export const recordTagsTable = pgTable(
  "record_tags",
  {
    recordId: integer("record_id")
      .notNull()
      .references(() => recordsTable.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tagsTable.id, { onDelete: "cascade" }),
  },
  (t) => [...linkPolicies("record_tags"), primaryKey({ columns: [t.recordId, t.tagId] })],
);
