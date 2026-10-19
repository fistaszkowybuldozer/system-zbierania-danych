# Kopie i odtwarzanie PostgreSQL

## Zakres i potwierdzone możliwości

Według dokumentacji Replit sprawdzonej 18 października 2026 r.:

- **Baza deweloperska:** odzyskanie przez cofnięcie do checkpointu Agenta; historia checkpointów obejmuje do 7 dni. To mechanizm cofnięcia stanu projektu, nie niezależna kopia eksportowana poza Replit.
- **Baza produkcyjna:** Replit udostępnia codzienne kopie i odtworzenie do punktu w czasie. Retencja zależy od planu: do 7 dni w Core oraz do 28 dni w Pro i Enterprise. Dostępne ustawienia i okres należy potwierdzić w Database → Settings dla właściwej bazy; dokumentacja nie potwierdza, jaki plan ani ustawienia ma to wdrożenie.
- Kopie produkcyjne są zarządzane przez Replit. Nie umieszczamy ich poświadczeń ani eksportów w repozytorium. Jeśli wymagane jest dodatkowe archiwum poza Replit, przed jego wdrożeniem właściciel danych musi wskazać zatwierdzone, trwałe i odseparowane miejsce, retencję oraz uprawnione role.

## Odpowiedzialność i kontrola

Właściciel Workspace lub wyznaczony administrator bazy odpowiada za:

1. Potwierdzenie w Database → Settings, że dla produkcji włączono oczekiwane kopie, oraz zapisanie faktycznie dostępnej retencji zgodnej z planem.
2. Cotygodniowe sprawdzenie, czy najnowsza kopia produkcyjna jest aktualna i czy nie ma błędu; sprawdzenie również po zmianie planu lub ustawień.
3. Utrzymanie punktu kontrolnego przed istotną zmianą danych w środowisku deweloperskim oraz znajomość procedury rollback.
4. Okresowy test opisany niżej. Nie należy uznawać powodzenia tego lokalnego testu za potwierdzenie, że platformowa kopia produkcyjna została wykonana.

Nie znamy planu konta ani stanu ustawień Database → Settings z repozytorium. Operator musi potwierdzić je w panelu i wpisać aktualny plan, retencję oraz datę ostatniej poprawnej kopii do rejestru operacyjnego zespołu.

## Lokalny test kopii i odtworzenia

Uruchom z katalogu głównego:

```sh
pnpm --filter @workspace/db run test:backup-restore
```

Test uruchamia tymczasowy lokalny PostgreSQL, tworzy pusty schemat z aktualnego schematu Drizzle, wstawia wyłącznie syntetyczne dane, tworzy archiwum `pg_dump`, odtwarza je do osobnej bazy w tymczasowym klastrze i sprawdza role wraz z przypisaniem użytkownika, rekord, tag i jego powiązanie, historię rekordu oraz historię encji. Nie odczytuje `DATABASE_URL` bieżącego środowiska ani nie łączy się z bazą deweloperską lub produkcyjną; przekazuje Drizzle Kit lokalny adres tymczasowej bazy. Kopia i klaster są usuwane po zakończeniu. Wymaga lokalnych poleceń `initdb`, `pg_ctl`, `createdb`, `pg_dump`, `pg_restore`, `psql`, Node.js oraz dostępnego `pnpm`.

Każdy błąd narzędzi, tworzenia kopii, odtwarzania lub kontroli danych kończy polecenie kodem różnym od zera; wynik `PASS` zawiera zmierzony czas odtworzenia i walidacji dla tego lokalnego przypadku. Zapisz wynik i datę testu w rejestrze operacyjnym. Ten pomiar nie jest deklarowanym RTO produkcji.

**Ostatni test:** 18 października 2026 r. — wynik `PASS`; lokalne odtworzenie i kontrola danych zajęły 0,063 s. To czas dla małego, syntetycznego zbioru w lokalnym klastrze, nie szacowany ani potwierdzony czas odzyskania produkcji.

## Postępowanie przy awarii lub błędzie kopii

1. Nie uruchamiaj automatycznego odtwarzania i nie wybieraj produkcyjnej bazy jako celu testu.
2. Zapisz czas zdarzenia, środowisko, komunikat błędu oraz ostatnią potwierdzoną poprawną kopię. Ogranicz dalsze zapisy tylko zgodnie z procedurą incydentową zespołu; nie kasuj danych ani kopii.
3. Jeśli lokalny test zakończył się błędem, zachowaj komunikat i zgłoś go właścicielowi Workspace. Napraw przyczynę i ponów test; nie uznawaj kopii za sprawdzoną, dopóki nie zobaczysz `PASS`.
4. Jeśli kopia produkcyjna jest nieaktualna lub jej status jest błędny, nie wykonuj restore. Właściciel Workspace powinien zweryfikować dostępne punkty odzyskiwania i zgłosić problem administratorowi/obsłudze Replit, zachowując istniejące dane.
5. Odtwarzanie produkcji wymaga jawnej decyzji właściciela danych, potwierdzenia punktu w czasie, zakresu utraconych zapisów i wpływu na użytkowników. Najpierw użyj odizolowanego celu, jeśli panel Replit to umożliwia; w przeciwnym razie uzgodnij okno prac i zatwierdź przywrócenie przed wykonaniem go ręcznie w panelu. Po przywróceniu sprawdź rekordy, tagi, role i historię przed wznowieniem ruchu.

### Dokumentacja Replit

- [Data recovery](https://docs.replit.com/features/data-and-storage/data-recovery)
- [Development and production](https://docs.replit.com/features/data-and-storage/development-and-production)
- [Checkpoints and rollbacks](https://docs.replit.com/features/version-control/checkpoints-and-rollbacks)
