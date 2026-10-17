# Wersjonowanie kodu z GitHub

Repozytorium: **https://github.com/fistaszkowybuldozer/system-zbierania-danych**

Ten projekt jest zintegrowany z GitHub, co umożliwia śledzenie historii zmian,
wydawanie wersji i powrót do poprzednich stanów kodu.

---

## Bramka zależności całego workspace

Workflow **Workspace dependencies** działa przy każdym pull requeście (również
zmieniającym wyłącznie zależności), pushu na `main` i na żądanie. Nie wymaga
sekretów aplikacji, sesji użytkownika ani bazy danych.

Ten sam zestaw kontroli można uruchomić lokalnie i w walidacji Replit:

```bash
pnpm run check:dependencies
```

1. `pnpm install --frozen-lockfile` odrzuca niespójny manifest/lockfile zamiast go naprawiać.
2. Testy samej bramki sprawdzają m.in. rozdzielenie typów i nieaktualny lockfile.
3. Kontrola typów Reacta sprawdza cały graf lockfile, także zależności pośrednie
   i konteksty peerów. Wymaga jednej przypiętej wersji każdego pakietu typów,
   zgodnej z katalogiem pnpm.
4. `pnpm run typecheck` sprawdza wspólne biblioteki, API, aplikację webową,
   Expo, Canvas oraz skrypty. Nie zmienia konfiguracji ani poziomu kontroli TypeScript.

Node 24 i wersja pnpm zapisana w `packageManager` są wspólne dla lokalnego
uruchomienia i GitHub Actions. Po zmianie zależności aktualizuj lockfile zwykłą
instalacją, zatwierdź go razem z manifestami, a następnie uruchom bramkę.

Aby GitHub **blokował przycisk merge**, administrator repozytorium musi ustawić
**Workspace dependency gate** jako wymagany status check w ochronie `main`
lub regule pull requestów. Sam plik workflow uruchamia kontrolę, ale nie zmienia
ustawień ochrony repozytorium. Instalacja i walidacja po scaleniu nie zastępują
tej kontroli przed scaleniem.

---

## Wymagania

Sekret `GITHUB_TOKEN` musi być skonfigurowany w Replit Secrets (już dodany).
Skrypty używają go automatycznie — nie trzeba nic ustawiać ręcznie.

> **Bezpieczeństwo:** Nigdy nie wklejaj `GITHUB_TOKEN` bezpośrednio w kodzie
> ani nie wypisuj go poleceniem `echo`. Trzymaj token wyłącznie w Replit Secrets.
> Token jest wstrzykiwany do URL git tylko w czasie wykonania skryptu i nie jest
> zapisywany w historii `.git/config`.

---

## Szybki start

### Wypchnięcie nowej wersji

```bash
./scripts/release.sh v1.0.0 "Pierwsza wersja produkcyjna"
```

Skrypt automatycznie:
1. Commituje wszystkie niezapisane zmiany
2. Tworzy tag z numerem wersji (np. `v1.0.0`)
3. Wypycha commit i tag na GitHub

### Powrót do poprzedniej wersji

```bash
./scripts/checkout-version.sh v1.0.0
```

Aby wrócić do bieżącej wersji (main):

```bash
git checkout main
```

---

## Konwencja wersjonowania

Format: **`vMAJOR.MINOR.PATCH`**

| Typ zmiany | Przykład | Kiedy stosować |
|---|---|---|
| PATCH | `v1.0.1` | Poprawki błędów bez nowych funkcji |
| MINOR | `v1.1.0` | Nowe funkcje, wstecznie kompatybilne |
| MAJOR | `v2.0.0` | Zmiany łamiące kompatybilność |

Przykłady:
```
v1.0.0 — Pierwsza wersja produkcyjna
v1.1.0 — Dodano OCR w aplikacji mobilnej
v1.2.0 — Eksport raportów do PDF
v2.0.0 — Nowa architektura bazy danych
```

---

## Przeglądanie historii zmian

### Lista wszystkich wersji

```bash
git --no-optional-locks tag --sort=-version:refname
```

### Historia commitów

```bash
git --no-optional-locks log --oneline
```

### Historia konkretnej wersji

```bash
git --no-optional-locks show v1.0.0
```

### Porównanie dwóch wersji

```bash
git --no-optional-locks diff v1.0.0 v1.1.0
```

### Zmiany w konkretnym pliku

```bash
git --no-optional-locks log --oneline -- artifacts/api-server/src/routes/records.ts
```

---

## Ręczne wypychanie na GitHub

Jeśli wolisz bez skryptów — użyj zmiennej GITHUB_TOKEN z Replit Secrets:

```bash
REPO="https://fistaszkowybuldozer:${GITHUB_TOKEN}@github.com/fistaszkowybuldozer/system-zbierania-danych.git"

# Commit i push
git add -A
git commit -m "opis zmian"
GIT_TERMINAL_PROMPT=0 git --no-optional-locks push "$REPO" main

# Tagowanie i push tagu
git tag -a v1.0.0 -m "Opis wersji"
GIT_TERMINAL_PROMPT=0 git --no-optional-locks push "$REPO" v1.0.0

# Pobranie wszystkich tagów
GIT_TERMINAL_PROMPT=0 git --no-optional-locks fetch "$REPO" --tags
```

---

## Struktura repozytorium

```
/
├── artifacts/
│   ├── api-server/          # Backend Express + TypeScript
│   ├── web-app/             # Aplikacja webowa React + Vite
│   └── mobile-app/          # Aplikacja mobilna Expo
├── lib/
│   ├── db/                  # Schemat bazy danych (Drizzle ORM)
│   └── api-client-react/    # Klient API (React Query + typy z OpenAPI)
├── scripts/
│   ├── release.sh           # Wydawanie nowej wersji
│   ├── checkout-version.sh  # Przełączanie na poprzednią wersję
│   └── post-merge.sh        # Uruchamiany po merge (pnpm install + db push)
├── GITHUB_WORKFLOW.md       # Ten plik
└── .gitignore               # Wykluczone pliki (node_modules, .env, dist, secrets)
```

---

## Rozwiązywanie problemów

### Push odrzucony (rejected)

```bash
# Pobierz zmiany z GitHub i spróbuj ponownie
REPO="https://fistaszkowybuldozer:${GITHUB_TOKEN}@github.com/fistaszkowybuldozer/system-zbierania-danych.git"
GIT_TERMINAL_PROMPT=0 git --no-optional-locks fetch "$REPO" main
git rebase origin/main
```

### Tag już istnieje

Nie można nadpisać istniejącego tagu. Użyj kolejnego numeru wersji:

```bash
git --no-optional-locks tag --sort=-version:refname   # sprawdź istniejące tagi
./scripts/release.sh v1.0.1 "Opis poprawki"
```

### Powrót po checkout-version.sh

```bash
git checkout main
pnpm install   # przywróć zależności na bieżącą wersję
```
