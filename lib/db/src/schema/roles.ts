import { pgTable, serial, text, unique } from "drizzle-orm/pg-core";
import { createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const rolesTable = pgTable("roles", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(), // "administrator" | "operator" | "viewer"
  description: text("description").notNull().default(""),
}, (table) => [unique("roles_name_key").on(table.name)]);

export const selectRoleSchema = createSelectSchema(rolesTable);
export type Role = typeof rolesTable.$inferSelect;
