# Wersjonowanie kodu z GitHub

Ten projekt jest zintegrowany z GitHub, co umożliwia śledzenie historii zmian,
wydawanie wersji i powrót do poprzednich stanów kodu.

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
git tag --sort=-version:refname
```

### Historia commitów

```bash
git log --oneline
```

### Historia konkretnej wersji

```bash
git show v1.0.0
```

### Porównanie dwóch wersji

```bash
git diff v1.0.0 v1.1.0
```

### Zmiany w konkretnym pliku

```bash
git log --oneline -- artifacts/api-server/src/routes/records.ts
```

---

## Ręczne komendy git

Jeśli wolisz bez skryptów:

```bash
# Commitowanie zmian
git add -A
git commit -m "opis zmian"

# Tagowanie wersji
git tag -a v1.0.0 -m "Opis wersji"

# Wypychanie na GitHub
git push origin main
git push origin v1.0.0

# Pobranie zmian z GitHub
git pull origin main

# Pobranie wszystkich tagów
git fetch origin --tags
```

---

## Struktura repozytorium

```
/
├── artifacts/
│   ├── api-server/       # Backend Express + TypeScript
│   ├── web-app/          # Aplikacja webowa React + Vite
│   └── mobile-app/       # Aplikacja mobilna Expo
├── lib/
│   ├── db/               # Schemat bazy danych (Drizzle ORM)
│   └── api-client-react/ # Klient API (React Query)
├── scripts/
│   ├── release.sh        # Skrypt wydawania wersji
│   └── checkout-version.sh # Skrypt przełączania wersji
└── GITHUB_WORKFLOW.md    # Ten plik
```

---

## Rozwiązywanie problemów

### `git push` odrzucony

Gałąź main może być chroniona. Pobierz zmiany i spróbuj ponownie:

```bash
git pull origin main --rebase
git push origin main
```

### Tag już istnieje

Nie można nadpisać istniejącego tagu. Użyj kolejnego numeru wersji:

```bash
git tag --sort=-version:refname  # sprawdź istniejące tagi
./scripts/release.sh v1.0.1 "Opis poprawki"
```

### Powrót po checkout-version.sh

```bash
git checkout main
pnpm install  # przywróć zależności na bieżącą wersję
```
