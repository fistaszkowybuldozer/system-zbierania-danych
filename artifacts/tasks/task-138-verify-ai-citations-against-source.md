# Task #138 — Zweryfikuj cytaty AI w tekście dokumentu przed pokazaniem

Status przy zapisie: Drafts
Zależności: #128

---

## What & Why
The server checks citation shape and page bounds, but it does not independently confirm that the quoted fragment appears in the selected source. Comparing against recognized text would reduce unsupported citations.

## Done looks like
- Extract searchable text from supported PDFs and images without sending unselected files to AI.
- Reject or flag quotes that do not match normalized source text on the cited page.
- Cover punctuation, OCR noise, missing text, and multi-page documents with tests.

## Relevant files
- artifacts/api-server/src/lib/fieldExtractionWorker.ts
- artifacts/api-server/src/lib/document-files.ts
- artifacts/api-server/src/lib/document-preview.ts
- artifacts/api-server/src/test/field-extraction.test.ts
