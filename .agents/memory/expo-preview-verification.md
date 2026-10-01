---
name: Expo preview verification
description: Avoid false-positive health checks when verifying mobile routing in a multi-artifact workspace.
---

Do not treat HTTP 200 from the Expo domain as proof that mobile routing works. Check the response identity as well.

**Why:** When Expo was incorrectly routed through the shared path router, the public Expo domain returned the sibling Vite web app with HTTP 200. Local Metro health and successful local bundling did not catch this.

**How to apply:** Verify the public Expo domain's `/status` contains `packager-status:running`, its native manifest identifies the mobile app and advertises a publicly reachable bundle, and a screenshot renders mobile content. Verify the regular web and API domains separately so fixing Expo does not hide a sibling-service regression.