#!/bin/bash
set -euo pipefail

node lib/db/scripts/development-environment.mjs
pnpm install --frozen-lockfile
pnpm --filter @workspace/db run push
