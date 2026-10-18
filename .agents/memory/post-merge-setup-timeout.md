---
name: Post-merge setup timeout
description: Keep post-merge dependency setup within its actual run time while retaining safe development-only schema checks.
---

Post-merge dependency setup needs enough time for a cold, frozen workspace install and the development schema check. Do not weaken install or schema safety to work around short limits.

**Why:** timeouts shorter than a realistic cold install interrupt otherwise valid merges, while forced schema pushes risk destructive changes.

**How to apply:** size timeouts from cold-run measurements, keep the workspace install frozen, target the development database explicitly, and never add `--force` to a schema push.
