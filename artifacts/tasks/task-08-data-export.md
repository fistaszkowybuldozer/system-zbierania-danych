---
task_ref: "#8"
title: "Eksport danych do CSV / PDF"
board_state_at_capture: "Szkic"
depends_on: "#3"
---

# Eksport danych do CSV / PDF

  ## What & Why
  Użytkownicy zbierają dane po to, żeby je raportować. Brakuje możliwości pobrania listy rekordów lub wyniku raportu w formacie CSV lub PDF, który można przekazać dalej.

  ## Done looks like
  - Przycisk "Eksportuj CSV" na stronie /records (z aktualnymi filtrami) oraz /reports (wynik raportu)
  - Backend: endpoint GET /api/records/export?format=csv zwracający plik
  - Alternatywnie: generowanie CSV po stronie frontendu z załadowanych danych
  - Opcjonalnie: PDF z raportu (biblioteka pdfmake lub jsPDF)

  ## Relevant files
  - `artifacts/api-server/src/routes/records.ts` — endpoint eksportu
  - `artifacts/web-app/src/pages/records/index.tsx` — przycisk eksportu
  - `artifacts/web-app/src/pages/reports/index.tsx` — eksport wyników raportu
