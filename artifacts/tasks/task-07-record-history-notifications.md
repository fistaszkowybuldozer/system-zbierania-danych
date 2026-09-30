---
task_ref: "#7"
title: "Historia zmian i powiadomienia o rekordach"
board_state_at_capture: "Szkic"
depends_on: "#3"
---

# Historia zmian i powiadomienia o rekordach

## What & Why
Obecnie nie ma śladu tego, kto i kiedy zmienił dany rekord, a użytkownicy nie wiedzą, kiedy ktoś inny doda lub zmodyfikuje dane bez ręcznego odświeżania listy. Ta funkcja dodaje: (1) historię zmian widoczną na karcie rekordu oraz (2) powiadomienia w aplikacji webowej informujące o najnowszej aktywności.

## Done looks like
- Każde utworzenie, edycja i usunięcie rekordu jest automatycznie zapisywane w historii zmian (kto, kiedy, jaka akcja, co się zmieniło).
- Strona szczegółów rekordu pokazuje sekcję "Historia zmian" w porządku chronologicznym (najnowsze na górze), opisaną w czytelny sposób (np. "Tytuł zmieniony z X na Y", "Dodano tag: Pilne").
- W górnym pasku aplikacji webowej pojawia się ikona powiadomień z licznikiem nieprzeczytanych zmian w rekordach.
- Kliknięcie ikony pokazuje listę ostatniej aktywności (kto co zrobił i kiedy) z linkiem do danego rekordu i oznacza powiadomienia jako przeczytane.
- Historia i powiadomienia są widoczne dla wszystkich zalogowanych ról (administrator, operator, viewer) — tak jak sama lista rekordów.

## Out of scope
- Powiadomienia e-mail lub push — tylko powiadomienia w aplikacji webowej.
- Historia zmian dla tagów, użytkowników i definicji raportów — tylko rekordy.
- Powiadomienia w aplikacji mobilnej.
- Pojedyncze oznaczanie każdego powiadomienia jako przeczytane/nieprzeczytane — wystarczy zbiorcze oznaczenie po otwarciu panelu.
- Dostarczanie w czasie rzeczywistym (WebSockets/SSE) — odświeżanie przy otwarciu panelu/nawigacji wystarczy.

## Steps
1. **Schemat bazy danych** — dodać tabelę historii zmian rekordów (rekord, użytkownik, akcja, zmienione pola, znacznik czasu) oraz sposób śledzenia, co dany użytkownik już przejrzał (np. znacznik czasu ostatniego przejrzenia powiadomień).
2. **Zapisywanie historii w backendzie** — przy tworzeniu, edycji i usuwaniu rekordu automatycznie dopisywać wpis do historii wraz z czytelnym podsumowaniem zmienionych pól i tagów.
3. **Endpointy API** — udostępnić historię zmian dla pojedynczego rekordu, listę ostatniej aktywności do powiadomień oraz akcję oznaczenia powiadomień jako przeczytane; zaktualizować specyfikację API i wygenerować klienty.
4. **UI: historia na karcie rekordu** — pokazać sekcję historii zmian na stronie szczegółów rekordu.
5. **UI: powiadomienia w pasku aplikacji** — dodać ikonę powiadomień z licznikiem i rozwijaną listą ostatniej aktywności w layoucie aplikacji webowej.

## Relevant files
- `lib/db/src/schema/records.ts`
- `lib/db/src/schema/index.ts`
- `lib/db/src/schema/users.ts`
- `artifacts/api-server/src/routes/records.ts`
- `artifacts/api-server/src/routes/index.ts`
- `artifacts/api-server/src/middlewares/auth.ts`
- `lib/api-spec/openapi.yaml`
- `artifacts/web-app/src/pages/records/edit.tsx`
- `artifacts/web-app/src/components/layout.tsx`
- `artifacts/web-app/src/App.tsx`
