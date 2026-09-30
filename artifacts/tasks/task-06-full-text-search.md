---
task_ref: "#6"
title: "Wyszukiwanie pełnotekstowe rekordów"
board_state_at_capture: "Szkic"
depends_on: "#3"
---

# Wyszukiwanie pełnotekstowe rekordów

  ## What & Why
  Aktualnie rekordy można filtrować tylko po tagu i źródle. Użytkownicy potrzebują możliwości wyszukiwania po tytule lub treści rekordu, żeby szybko znaleźć konkretny dokument.

  ## Done looks like
  - Pole wyszukiwania na stronie /records z filtrowaniem po tytule i treści
  - Backend: nowy parametr ?search= w GET /api/records z ILIKE lub pełnotekstowym pg_trgm
  - Generowany klient i spec zaktualizowane
  - Wyniki w czasie rzeczywistym (debounce 300ms)

  ## Relevant files
  - `lib/api-spec/openapi.yaml` — dodać parametr search do GET /records
  - `artifacts/api-server/src/routes/records.ts` — query z ILIKE
  - `artifacts/web-app/src/pages/records/index.tsx` — pole search UI
  - `lib/api-client-react/src/generated/api.ts` — po codegen
