# Task #90 — Usuń filtry powiadomień dla skasowanych tagów

Status przy zapisie: Drafts
Zależności: #69

---

## What & Why
Po usunięciu tagu jego identyfikator może pozostać zapisany w preferencjach użytkowników. Nie ma go już na liście w ustawieniach, a filtr może po cichu ukrywać wszystkie wpisy.

## Done looks like
- Usunięcie tagu usuwa jego identyfikator z preferencji powiadomień wszystkich użytkowników w tej samej transakcji.
- Jeśli był to ostatni wybrany tag, pusty wybór przywraca powiadomienia ze wszystkich obszarów.
- Test potwierdza zachowanie po usunięciu tagu.

## Relevant files
- artifacts/api-server/src/routes/tags.ts
- artifacts/api-server/src/routes/notifications.ts
- artifacts/api-server/src/test/notifications.test.ts
