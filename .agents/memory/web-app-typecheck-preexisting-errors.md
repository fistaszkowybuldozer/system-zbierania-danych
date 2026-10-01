---
name: React type alignment across web and Expo
description: Why all workspace consumers must share Expo-compatible React types, including transitive component dependencies.
---

Keep React and React DOM types on the React minor supported by the installed Expo SDK across the entire workspace, including transitive JSX component dependencies. Do not solve duplicate-type errors with casts, error suppression, or runtime bundler deduplication.

**Why:** React ref cleanup types use a unique symbol. Two type-package versions can produce incompatible refs even when their definitions look identical and the application bundles successfully. Web-only type upgrades can therefore break shared dependencies without changing runtime React.

**How to apply:** For future React/Expo upgrades, align both runtime and type compatibility together. Verify the root workspace typecheck (which rebuilds shared declarations first), frozen-lockfile installation, and web and native bundles. Do not treat these ref errors as an accepted pre-existing failure.
