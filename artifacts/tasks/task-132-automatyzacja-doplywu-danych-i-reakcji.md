# Task #132 — Automatyzuj dopływ danych i reakcje

Status przy zapisie: Active (oczekuje na rozpoczęcie)
Zależności: #130
Blokada: limit równoległości

---

## What & Why
Dodaj kontrolowane przyjmowanie danych z zewnętrznych formularzy, webhooków i poczty oraz reguły biznesowe, np. nowy dokument z tagiem X przypisuje właściciela i termin. Reguły są jawne, audytowalne i ograniczone uprawnieniami.

## Done looks like
- Administrator konfiguruje źródło formularza/webhooka z zakresem i mapowaniem pól; niepoprawny podpis lub powtórzony identyfikator zdarzenia nie powoduje nieautoryzowanego zapisu ani duplikatu.
- Jedna wybrana skrzynka pocztowa może dostarczać wiadomości i załączniki do rekordów/spraw z zachowaniem identyfikatora wiadomości; dostawcę i połączenie użytkownik wybiera przed konfiguracją.
- Kreator reguł ma wyzwalacze i warunki dotyczące typu, pól, tagów i statusu oraz akcje: tag, odpowiedzialny, termin, dozwolony status i powiadomienie wewnętrzne.
- Przed aktywacją dostępny jest test na przykładzie bez trwałego wykonania działań; historia pokazuje wejście, rezultat i błąd bez ujawniania sekretów.
- Trwałe kolejki, limity ponowień i ochrona przed pętlami zapobiegają lawinie działań; odebranie dostępu lub wyłączenie źródła zatrzymuje nowe zapisy.
- Reguły nie omijają procesu zatwierdzania, a ewentualne wysyłki zewnętrzne lub przekazanie prywatnych danych wymagają osobnej jawnej zgody.

## Out of scope
- Dowolny kod użytkownika, integracja z każdym dostawcą poczty, automatyczne kasowanie danych i masowe wysyłki zewnętrzne.

## Steps
1. Dodaj źródła formularzowe i webhooki z mapowaniem, walidacją podpisu i deduplikacją oraz kontrolą przestrzeni.
2. Po wyborze dostawcy podłącz jedno źródło pocztowe przez dostępny bezpieczny mechanizm integracji; nie proś o hasła ani nie zastępuj połączenia atrapą.
3. Zbuduj administracyjny kreator reguł, tryb testu i wspólny silnik dozwolonych akcji.
4. Dodaj trwałe wykonania, historię, ponowienia i ochronę przed pętlą oraz testy błędów, duplikatów, wyłączenia i utraty dostępu.

## Architectural constraints
Zachowaj istniejące aplikacje, logowanie, PostgreSQL, historię oraz zgodność istniejących rekordów. Zmiany schematu mają być addytywne i sprawdzane na development; nie uruchamiaj migracji produkcyjnych. Rozszerzaj OpenAPI i generowany klient, nie edytuj ręcznie wygenerowanego kodu. Testy zapisujące dane wykonuj wyłącznie na zweryfikowanej bazie development; testy na fizycznych telefonach umieszczaj w kolejce do czasu zgłoszenia gotowości przez użytkownika.

## Relevant files
- `artifacts/api-server/src/routes/index.ts`
- `artifacts/api-server/src/routes/records.ts`
- `artifacts/api-server/src/routes/notifications.ts`
- `artifacts/api-server/src/lib/bulkTagJobWorker.ts`
- `lib/db/src/schema/index.ts`
- `lib/api-spec/openapi.yaml`
- `artifacts/web-app/src/App.tsx`
