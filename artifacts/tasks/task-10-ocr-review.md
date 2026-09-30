---
task_ref: "#10"
title: "Show OCR scan results more clearly and let users fix mistakes before saving"
board_state_at_capture: "Szkic"
depends_on: "#4"
---

# Show OCR scan results more clearly and let users fix mistakes before saving

  ## What & Why
  The verify screen (artifacts/mobile-app/app/verify.tsx) shows raw OCR text in a basic form. Users need a cleaner way to review the extracted text, correct errors, and choose tags before saving.

  ## Done looks like
  - The verify screen shows the original photo alongside the extracted fields
  - Users can edit the title and content inline before saving
  - Tag picker is easy to use (chips/multi-select, not raw list)
  - Save button sends the record to the API with source="mobile"

  ## Relevant files
  - `artifacts/mobile-app/app/verify.tsx` — verification screen
  - `artifacts/mobile-app/app/scan.tsx` — OCR scan screen (sends image to /api/ocr)
  - `artifacts/mobile-app/components/TagPicker.tsx` — tag picker component
  - `artifacts/api-server/src/routes/ocr.ts` — OCR endpoint
