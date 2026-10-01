# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Multi-source data collection system with web app, mobile app, and API. Data is tagged and organized into reports.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Authentication**: Clerk (Replit-managed)
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Architecture

### Database Schema (lib/db/src/schema/)
- `users` — Clerk user ID, email, role (administrator/operator/viewer)
- `tags` — name + color hex for categorizing records
- `records` — title, content, source (web_form/mobile/api), createdBy
- `record_tags` — many-to-many join between records and tags
- `report_definitions` — named report queries (queryConfig JSON: type + optional params)

### User Roles
- **administrator**: full access including user management, tag/record deletion, report definition management
- **operator**: can create/edit records and tags, run reports
- **viewer**: read-only access to records, tags, summaries, reports

### API Endpoints (artifacts/api-server)
- `/api/healthz` — health check
- `/api/users/me` — current user info
- `/api/users` — list users (admin)
- `/api/users/:id/role` — change role (admin)
- `/api/tags` — CRUD for tags
- `/api/records` — CRUD for records (with tag/source/date filtering)
- `/api/records/summary` — aggregate stats (by tag, by source, by month)
- `/api/report-definitions` — CRUD for report definitions
- `/api/report-definitions/:id/run` — execute report (types: count_by_tag, count_by_source, count_by_month, records_by_tag)

### Report Types (queryConfig.type)
- `count_by_tag` — record counts per tag
- `count_by_source` — record counts per source
- `count_by_month` — monthly record trend
- `records_by_tag` — full record list for a given tagId

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

### Mobile App (artifacts/mobile-app)
- Built with Expo 54 + expo-router, @clerk/expo (v3.2.7 from legacy import path)
- Sign-in screen, home (records list), add record, scan (OCR), verify OCR result
- Uses `@clerk/expo/legacy` for `useSignIn` — the main `@clerk/expo` export uses signals-based API incompatible with destructuring

### Mobile Workflow Setup (Important)
- **"artifacts/mobile-app: expo"** runs the actual Metro bundler on the artifact's injected `PORT` — use this workflow for the QR code.
- The **"Project"** run button starts the existing managed API, web, and Expo workflows, plus the database schema safety check. Do not launch these services together in a separate shell workflow: it bypasses their injected ports and routing.
- To restart Metro, restart **"artifacts/mobile-app: expo"**. A failed workflow or HTTP 502 is not an ignorable health-check condition.
- Application routing is managed by artifact service definitions, without manual `.replit [[ports]]` overrides.

## Important Notes

- Orval zod config uses `mode: "single"` (not "split") to avoid naming conflicts between Zod validators and TypeScript interfaces
- Clerk lazy-sync: user is created in local DB on first authenticated request with viewer role
- The `source` field on records tracks data origin: web_form (manual web form), mobile (app), api (future API)

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
