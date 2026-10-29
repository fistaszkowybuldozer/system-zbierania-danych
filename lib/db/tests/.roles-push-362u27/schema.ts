
      import { pgTable, text, integer } from "drizzle-orm/pg-core";
      import { serial, unique } from "drizzle-orm/pg-core";
       const rolesTable = pgTable("roles", {
         id: serial("id").primaryKey(),
         name: text("name").notNull(),
         description: text("description").notNull().default("")
       }, (table) => [unique("roles_name_unique").on(table.name)]);
      export { rolesTable };
      export const users = pgTable("users", {
        id: text("id").primaryKey(),
        roleId: integer("role_id").notNull().references(() => rolesTable.id)
      });
      export const additiveProbe = pgTable("schema_push_probe", {
        id: integer("id").primaryKey(),
        note: text("note")
      });
    