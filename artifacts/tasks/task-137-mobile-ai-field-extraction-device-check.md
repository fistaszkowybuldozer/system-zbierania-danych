# Task #137 — Sprawdź pola AI na telefonie po zgłoszeniu gotowości

Status przy zapisie: Drafts
Zależności: #128

---

## What & Why
Web and browser regression checks pass, but the new native review screen still needs a real-device check. Keep this queued until the user says physical-device testing is ready.

## Done looks like
- On iOS and Android, choose an attached document, a published form version, and a type.
- Verify citations, missing values, uncertainty, accept/edit/reject actions, and save conflict handling.
- Run no physical-device tests before the user reports readiness.

## Relevant files
- artifacts/mobile-app/components/FieldExtractionModal.tsx
- artifacts/mobile-app/components/RecordAttachments.tsx
- artifacts/mobile-app/components/DocumentPreviewModal.tsx
