# Stan realizacji zadań — 2026-10-01

Ten plik rozdziela status zapisany na tablicy zadań od faktycznego stanu zmian w repozytorium. Szkice zadań są zachowane osobno w tym katalogu.

## Zakończone i scalone
- **#1 — Fundament: backend, baza danych i autoryzacja**
- **#2 — Backend OCR: rozpoznawanie tekstu z fotografii**
- **#3 — Aplikacja webowa: formularz i zestawienia**
- **#4 — Aplikacja mobilna: formularz i OCR**
- **#5 — Integracja z GitHub: wersjonowanie kodu**
- **#16 — Odblokowanie zmian schematu bazy**
- **#17 — Historia i powiadomienia na telefonie**
- **#18 — Historia zmian tagów i raportów**

## Zadania niedomknięte na tablicy i rozbieżności statusu
Stan tablicy jest zapisany niezależnie od implementacji w repozytorium. Pełne treści zachowanych szkiców znajdują się w odpowiadających im plikach task-*.md.
- **#6 — Wyszukiwanie pełnotekstowe rekordów** — brak wyszukiwania po tytule i treści.
- **#7 — Historia zmian i powiadomienia o rekordach** — opisane funkcje istnieją już w kodzie; szkic wymaga porównania kryteriów i uporządkowania statusu, aby nie powielać pracy.
- **#8 — Eksport danych do CSV / PDF** — niezaimplementowany.
- **#9 — Rejestracja nowych kont w aplikacji mobilnej** — brak ekranu rejestracji w aplikacji.
- **#10 — Czytelniejsza weryfikacja OCR** — częściowo zrealizowany: poprawianie tekstu i wybór tagów działają; brakuje widoku oryginalnego zdjęcia obok wyniku.
- **#11 — Wprowadzanie danych offline i synchronizacja** — niezaimplementowane.
- **#19 — Bezpieczne aktualizacje schematu bez usuwania ról** — wdrożone w kodzie i bazie deweloperskiej; task board nadal pokazuje propozycję, stan zadania nie był aktualizowany.
- **#20 — Poprawna rola dla każdego konta** — wdrożono NOT NULL oraz klucz obcy w bazie deweloperskiej; task board nadal pokazuje propozycję.
- **#21 — Testy licznika aktywności i usuniętych rekordów** — pozostają do realizacji.
- **#22 — Przeglądanie aktywności starszej niż 30 zmian** — pozostaje do realizacji.
- **#25 — Catch role problems before they block a user from signing in** — wdrożone i zaliczone; tablica zadań oznacza je jako zrealizowane.

## Szczegóły wykonania #19 i #20
- Definicja unikalności roles.name w Drizzle ma teraz jawną nazwę zgodną z istniejącą bazą: roles_name_key. Dzięki temu zwykły drizzle-kit push nie próbuje dodawać równoważnego ograniczenia pod inną nazwą.
- Pole users.role_id już było oznaczone jako wymagane i powiązane kluczem obcym w źródłowym schemacie. Baza deweloperska została doprowadzona do zgodności i wymusza NOT NULL.
- Przed zmianą sprawdzono, że żaden istniejący użytkownik nie ma pustej roli ani odwołania do nieistniejącej roli. Po zmianie potwierdzono is_nullable = NO, klucz obcy i zachowanie obecnych przypisań.
- Zastosowano zwykłe pnpm --filter @workspace/db run push; zakończyło się komunikatem Changes applied, bez pytania o wyczyszczenie tabeli roles. Nie używano push-force i nie usuwano rekordów.

## Testy regresji ról — #25
- Dodano testy pierwszego logowania, zachowania istniejącej roli, brakującej roli, walidacji zmiany roli, seedowania i konfliktu identyfikatora.
- Test integracyjny sprawdza faktyczne ograniczenia PostgreSQL oraz seedowanie w transakcji wycofywanej po asercjach, więc dane deweloperskie pozostają bez zmian.
- `pnpm --filter @workspace/api-server run test` — 9 testów zaliczonych, 0 pominiętych.

## Weryfikacja i ograniczenia
- pnpm run typecheck:libs — zaliczone.
- pnpm --filter @workspace/api-server run typecheck — zaliczone.
- API uruchomiło się ponownie po zmianie; sprawdzono endpoint zdrowia.
- Zmiana została zastosowana tylko w bazie deweloperskiej. Próba odczytu produkcji wykazała, że nie ma jeszcze utworzonej bazy produkcyjnej, więc nie można jej zweryfikować ani zmienić. Produkcyjny schemat będzie aktualizowany standardową ścieżką publikacji po jej utworzeniu.
- Poprzedni pełny przegląd odnotował istniejące błędy sprawdzania typów webu w komponentach kalendarza i spinnera; nie dotyczą one #19 ani #20.
