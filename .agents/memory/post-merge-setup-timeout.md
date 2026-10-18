---
name: Post-merge setup timeout
description: Keep post-merge dependency setup within its actual run time while retaining safe development-only schema checks.
---

The post-merge setup runs a frozen pnpm workspace install before applying the Drizzle schema to development. A 20-second limit is too short for a cold install and can interrupt otherwise valid merges.

**Why:** a task merge hit the configured timeout while installing dependencies; a four-minute limit allowed the same setup flow to complete.

**How to apply:** size the post-merge timeout for the slowest realistic install plus schema check. Keep installation frozen, use the explicit `@workspace/db` package selector, and never add `--force` to the schema push.
