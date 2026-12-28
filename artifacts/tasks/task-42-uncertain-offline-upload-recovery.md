# Task #42 — Help operators resolve queued records with uncertain upload results

Status przy zapisie: Drafts
Zależności: #32

---

Add authenticated, account-scoped recovery for queued records whose prior upload may have been acknowledged or whose idempotency key conflicts. Current safe editing in artifacts/mobile-app/lib/offline-queue.ts deliberately blocks payload changes without definite non-creation evidence; operators otherwise must inspect records manually. Consider a receipt-status lookup in artifacts/api-server/src/routes/records.ts and actionable resolution UI in artifacts/mobile-app/app/(tabs)/index.tsx, without creating duplicates or losing drafts. Handle already-created/deleted receipts, account changes, unavailable network, and durable local acknowledgement. Never rotate an acknowledged key for a correction that should update an existing record.
