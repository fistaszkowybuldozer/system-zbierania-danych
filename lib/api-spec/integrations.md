# Wersjonowane API integracyjne

Bazowy adres API: `/api/v1`. Poświadczenia tworzy administrator na stronie
**Zarządzanie użytkownikami → Integracje API**. Klucz wiążę z jedną przestrzenią,
ma datę wygaśnięcia do 365 dni, limit 120 żądań na minutę i jest zwracany tylko
podczas tworzenia. Serwer zapisuje wyłącznie SHA-256 klucza. Zapisz token w
Replit Secrets lub innym menedżerze sekretów; nie umieszczaj go w kodzie,
repozytorium ani logach.

Każde żądanie API v1 wymaga:

```http
Authorization: Bearer <integration-token>
```

Integracja działa jako administrator, który ją utworzył. Serwer za każdym razem
sprawdza jego aktywne członkostwo w przypisanej przestrzeni i przekazuje żądanie
przez istniejące reguły dostępu, walidację, historię zmian oraz limity zadań AI.
Nagłówek `X-Workspace-Id` nie zmienia przestrzeni przypisanej do tokenu.

## Zakresy

| Zakres | Dostęp |
| --- | --- |
| `records:read` | Lista i wyszukiwanie rekordów, typy własne, sprawy i relacje |
| `records:write` | Tworzenie i aktualizacja rekordów, typów, spraw i relacji; rezerwacja pliku |
| `files:download` | Pobranie pliku lub jego podglądu po ponownym sprawdzeniu dostępu |
| `analysis:run` | Tworzenie, odczyt i ponawianie zadań analizy i syntezy |

Zapisanie wyniku AI jako rekordu lub notatki wymaga jednocześnie `analysis:run`
i `records:write`. Każda operacja wymaga jawnie wszystkich wskazanych zakresów.
API nie udostępnia innych tras istniejącego serwera.

## Przykłady

Utworzenie tokenu wykonuje administrator przez `POST /api/integrations`:

```json
{
  "name": "Import dokumentów",
  "scopes": ["records:read", "records:write"],
  "expiresAt": "2027-03-01T00:00:00.000Z"
}
```

Tworzenie rekordu obsługuje ponowienia przez ten sam klucz idempotencji:

```http
POST /api/v1/records
Authorization: Bearer <integration-token>
Idempotency-Key: 87a80574-09d8-42fb-9f1a-955209423e41
Content-Type: application/json
```

```json
{
  "title": "Faktura FV/2027/001",
  "content": "Treść lub metadane przekazane przez system źródłowy.",
  "source": "api",
  "tagIds": []
}
```

Powtórzenie tego samego żądania zwraca istniejący rekord. Użycie tego klucza
z inną treścią zwraca `409`. Aktualizacja przez `PUT /api/v1/records/{id}`
wymaga `expectedVersion`; niezgodna wersja zwraca `409` wraz z bieżącym
rekordem. `typedObject` może zawierać `typeId`, `schemaVersion` i `values`;
serwer sprawdza je względem opublikowanej wersji typu.

Plik dodaje się przez `POST /records/{id}/attachments`, wysłanie bajtów wyłącznie
na zwrócony prywatny `uploadUrl`, a następnie `POST
/records/{id}/attachments/{versionId}/complete`. Rozmiar pliku nie może
przekroczyć 512 MiB; serwer weryfikuje rzeczywisty rozmiar, sygnaturę i SHA-256.
Transfer i pobranie wymagają osobnych zakresów zapisu i pobierania.

Zadania AI tworzy się przez `POST /document-analyses`. Żądanie wskazuje od 1 do
5 rekordów i klucz idempotencji; obowiązują dotychczasowe limity liczby prób,
aktywności, dziennego użycia i długości źródeł. API nie uruchamia analizy bez
aktualnego dostępu do wszystkich źródeł.

## Odpowiedzi błędów i bezpieczeństwo

| Status | Znaczenie |
| --- | --- |
| `400` | Nieprawidłowe dane wejściowe |
| `401` | Brak, wygaśnięcie lub cofnięcie tokenu albo członkostwa |
| `403` | Brak zakresu lub uprawnienia |
| `404` | Zasób nie istnieje albo jest niedostępny dla tej tożsamości |
| `409` | Konflikt klucza idempotencji lub wersji |
| `413` | Przekroczony limit zawartości wejściowej, pliku lub kontekstu AI |
| `429` | Limit 120 żądań na minutę albo istniejący limit zadania AI |

JSON żądań jest ograniczony globalnie do 2 MiB. Duże pliki przesyła się
bezpośrednio do prywatnego magazynu przez adres uploadu. Klucze i treści żądań
nie trafiają do audytu; historia zapisuje tylko metodę, znormalizowaną operację,
kod odpowiedzi i czas. Token można cofnąć w panelu; kolejne żądanie zostanie
odrzucone bez opóźnienia.

## Wdrożenie produkcyjne

Zmiany schematu zostały zastosowane i sprawdzone wyłącznie w bazie development.
Ta praca nie zmienia bazy produkcyjnej. Przed użyciem API po publikacji trzeba
sprawdzić dostęp `workspace_runtime` do nowych tabel i polityk RLS w produkcji;
przepływ Publish nie kopiuje ręcznych `GRANT` ani polityk przypisanych do ról
własnych. Nie uruchamiaj skryptu development na produkcji. Szczegóły:
[Troubleshoot databases](https://docs.replit.com/help/troubleshooting/databases).

## Testowy klient

Wstaw token do sekretu środowiska `INTEGRATION_API_TOKEN`. Opcjonalnie ustaw
`INTEGRATION_API_BASE_URL` (domyślnie `http://localhost:80/api/v1` w workspace).
Następnie uruchom z katalogu repozytorium:

```sh
node lib/api-spec/examples/integration-smoke.mjs
```

Klient wykonuje tylko odczyty i wyświetla statusy oraz liczbę wyników, bez
drukowania tokenu ani treści rekordów.
