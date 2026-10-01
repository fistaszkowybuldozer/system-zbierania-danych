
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
    