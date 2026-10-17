---
name: React type alignment across web and Expo
description: Why all workspace consumers must share Expo-compatible React types, including transitive component dependencies.
---

Keep React and React DOM types on the React minor supported by the installed Expo SDK across the entire workspace, including transitive JSX component dependencies. Do not solve duplicate-type errors with casts, error suppression, or runtime bundler deduplication.

**Why:** React ref cleanup types use a unique symbol, while React Native package exports can make third-party declaration files resolve `react` to runtime JavaScript instead of the workspace `@types/react`. Both cases produce incompatible React component or ref types even when only one type version appears at the app root.

**How to apply:** For future React/Expo upgrades, align runtime and types together. When a package's declarations import React but its metadata omits the type peer, use a pnpm package extension to link the workspace's compatible `@types/react`; keep the lockfile current. Verify native and web typechecks and bundles. Do not use casts, error suppression, or runtime aliases, and do not treat these errors as pre-existing failures.

Treat a dependency change in any artifact as a cross-workspace change, even when only the mobile package manifest was edited.

**Why:** pnpm recomputes a shared peer graph. A filtered mobile/API scan check can pass while web or Canvas loses its React declaration links, without any source changes in those consumers.

**How to apply:** require a frozen-lockfile install and the canonical root typecheck for dependency changes; a successful scan-specific check is additional evidence, not a substitute for checking all consumers.
