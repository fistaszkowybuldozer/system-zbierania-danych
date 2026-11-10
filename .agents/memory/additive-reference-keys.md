---
name: Additive reference keys
description: Drizzle push ordering and composite reference keys on populated tables
---

When adding a composite foreign key to an existing populated table, verify that its prerequisite unique key exists before applying the dependent foreign key. Prefer a named unique index for new composite keys in this project's installed Drizzle version.

**Why:** Drizzle push treated an existing composite UNIQUE constraint as a replacement, removed it, and attempted the dependent foreign key before recreating the key. A named unique index avoided that introspection mismatch. Noninteractive stdin did not answer the safe “add without truncating” prompt, and the command proceeded to the subsequent permissions step without having synchronized the schema.

**How to apply:** Inspect the actual development database constraints and schema after a push, not only the process exit status. If a prerequisite is missing, add only that canonical unique index on the verified development database, then rerun the additive push and verify policy conditions and grants. Never select truncation or use a production migration to work around this.
