# 1. Cel i założenia projektu

Projekt to **centralny system zbierania, porządkowania i analizowania danych**, dostępny z przeglądarki oraz telefonu.

Podstawowy proces wygląda tak:

**Wprowadzenie danych lub zdjęcie dokumentu → weryfikacja treści → zapis rekordu → przypisanie tagów → zestawienia i raporty → historia zmian.**

Aplikacja może służyć np. do gromadzenia informacji z dokumentów, faktur, zamówień czy pracy terenowej. Obecnie zapisuje jednak przede wszystkim **tytuł, treść i tagi** — nie jest jeszcze wyspecjalizowanym systemem księgowym ani automatycznym parserem pól faktury.

### Główne założenia

- **Jedna wspólna baza danych** dla aplikacji webowej i mobilnej.
- **Web jako centrum przeglądania, raportowania i administracji.**
- **Telefon jako narzędzie wprowadzania danych**, szczególnie ze zdjęć.
- **Tagi zamiast sztywnego podziału dokumentów** na kategorie.
- **Rozdzielenie uprawnień** na administratora, operatora i użytkownika tylko do odczytu.
- **Rozliczalność zmian:** możliwość ustalenia, kto, kiedy i co zmienił.
- **Weryfikacja wyniku AI przed zapisaniem:** OCR pomaga wprowadzać dane, ale nie zastępuje decyzji użytkownika.

Technicznie projekt ma wspólne API i bazę PostgreSQL, aplikację webową React oraz aplikację mobilną Expo/React Native.

---

# 2. Funkcje aplikacji webowej

| Obszar | Co jest dostępne |
|---|---|
| **Konta** | Logowanie i rejestracja, zabezpieczenie ekranów wymagających zalogowania. |
| **Dashboard** | Liczba rekordów, wykresy według miesiąca, źródła i tagów oraz ostatnio dodane rekordy. |
| **Lista rekordów** | Przeglądanie z paginacją, filtrowanie według tagu, źródła i przedziału dat. |
| **Wprowadzanie danych** | Formularz tytułu, treści i tagów; możliwość szybkiego utworzenia nowego tagu. |
| **Obsługa rekordów** | Podgląd, edycja oraz usuwanie zgodnie z uprawnieniami. |
| **Tagi** | Tworzenie, zmiana nazwy i koloru, usuwanie przez administratora. |
| **Raporty** | Lista definicji, uruchamianie raportu i prezentowanie wyników w tabeli. |
| **Użytkownicy** | Administrator może przeglądać konta i zmieniać role. |
| **Historia rekordów** | Autor, data, rodzaj zdarzenia oraz zmiany tytułu, treści i tagów. |
| **Powiadomienia** | Dzwonek z liczbą nieprzeczytanych zmian rekordów wykonanych przez innych użytkowników. |
| **Historia tagów i raportów** | Historia pojedynczego obiektu i zbiorczy archiwum, również dla usuniętych elementów, z możliwością wczytania starszych wpisów. |

### Istotne ograniczenia webu

- Nie ma jeszcze **wyszukiwania po tytule i treści**.
- Nie ma **eksportu CSV/PDF**.
- Nie ma **formularza tworzenia i edycji definicji raportów**. Backend to obsługuje, ale ekran webowy pozwala obecnie tylko przeglądać i uruchamiać raporty oraz sprawdzać ich historię. Było to poza zakresem pierwotnego zadania webowego.
- OCR jest dostępny przez aplikację mobilną, nie przez formularz webowy.
- Powiadomienia obejmują **zmiany rekordów**, a nie zmiany tagów i definicji raportów.
- Panel aktywności pokazuje ostatnie **30 zdarzeń**.

### Uprawnienia

- **Administrator:** zarządzanie użytkownikami i rolami, tworzenie i edycja danych, usuwanie rekordów i tagów oraz zarządzanie definicjami raportów przez API.
- **Operator:** tworzenie i edycja rekordów i tagów, korzystanie z OCR i raportów; bez usuwania rekordów i tagów.
- **Przeglądający:** odczyt rekordów, zestawień, raportów i dostępnej historii; bez zapisu.

Uprawnienia są sprawdzane również po stronie serwera, nie tylko przez ukrywanie przycisków.

---

# 3. Funkcje aplikacji mobilnej

| Obszar | Co jest dostępne |
|---|---|
| **Logowanie** | Logowanie istniejącym kontem przez e-mail i hasło oraz wylogowanie. |
| **Lista rekordów** | Lista rekordów pochodzących z aplikacji mobilnej, odświeżanie gestem i ponawianie po błędzie. |
| **Ręczne dodawanie** | Wprowadzanie tytułu, treści i wybór istniejących tagów. |
| **Skanowanie** | Zrobienie zdjęcia aparatem albo wybór zdjęcia z galerii. |
| **OCR** | Przesłanie zdjęcia do AI i otrzymanie proponowanego tytułu, treści oraz tagów. |
| **Weryfikacja OCR** | Poprawienie tytułu i treści, wybór tagów i zapis rekordu. |
| **Szczegóły rekordu** | Podgląd danych i historii zmian. |
| **Aktywność zespołu** | Ostatnie zmiany innych użytkowników, licznik nieprzeczytanych i oznaczanie aktywności jako przeczytanej. |
| **Historia po usunięciu** | Obsługa sytuacji, gdy rekord został usunięty, ale zachowała się jego historia. |

### Istotne ograniczenia aplikacji mobilnej

- Brak rejestracji nowego konta i odzyskiwania hasła w aplikacji.
- Brak edycji i usuwania istniejących rekordów z telefonu.
- Lista pobiera obecnie **maksymalnie 50 rekordów ze źródłem „mobile”** — bez interfejsu wczytywania kolejnych stron.
- Brak wyszukiwania i filtrów dat/tagów.
- Brak ekranów raportowania, zarządzania tagami i użytkownikami.
- Brak pracy offline i kolejki synchronizacji.
- Zdjęcie dokumentu **nie jest trwale przechowywane jako załącznik rekordu**.
- Ekran weryfikacji pozwala poprawiać tekst, ale nie pokazuje oryginalnego zdjęcia obok wyniku.
- Interfejs nie jest jeszcze w pełni dostosowany do roli użytkownika: serwer blokuje niedozwolone operacje, ale telefon może nadal pokazywać akcję, której użytkownik nie może wykonać.
- Powiadomienia działają wewnątrz aplikacji — bez powiadomień systemowych push.

---

# 4. Stan projektu i realizacji zadań

**Projekt ma działający podstawowy zakres obu aplikacji, wspólny backend, OCR i historię zmian.** Jest to funkcjonalne MVP, ale nadal z lukami użytkowymi i technicznymi przed szerszym wdrożeniem.

Aktualna lista zawiera **8 zadań zakończonych i scalonych oraz 10 szkiców zadań**. Nie pokazuje obecnie zadania oczekującego na scalenie ani będącego w realizacji.

## Zakończone i scalone

| Zadanie | Rezultat |
|---|---|
| **#1 — Fundament: backend, baza danych i autoryzacja** | Wspólna baza, API, konta i role. |
| **#2 — Backend OCR: rozpoznawanie tekstu z fotografii** | Rozpoznawanie treści dokumentów przez AI. |
| **#3 — Aplikacja webowa: formularz i zestawienia** | Dashboard, rekordy, tagi, raporty i administracja użytkownikami. |
| **#4 — Aplikacja mobilna: formularz i OCR** | Logowanie, ręczne wprowadzanie danych, skanowanie i weryfikacja. |
| **#5 — Integracja z GitHub: wersjonowanie kodu** | Konfiguracja wersjonowania i skrypty obsługi wersji. |
| **#16 — Odblokowanie zmian schematu bazy** | Usunięcie pozostałości dawnego sposobu przechowywania ról. |
| **#17 — Historia i powiadomienia na telefonie** | Historia rekordu i aktywność zespołu w aplikacji mobilnej. |
| **#18 — Historia zmian tagów i raportów** | Trwały audyt zmian, dostępny w webie także po usunięciu obiektu. |

## Istniejące szkice i ich rzeczywisty stan

*Angielskie tytuły poniżej przedstawiam w polskim tłumaczeniu.*

| Zadanie | Co pozostaje |
|---|---|
| **#6 — Wyszukiwanie pełnotekstowe rekordów** | Wyszukiwanie po tytule i treści nie jest wdrożone. |
| **#7 — Historia zmian i powiadomienia o rekordach** | **Status wymaga uporządkowania:** opisane funkcje już istnieją w kodzie. Nie należy realizować ich ponownie bez sprawdzenia pozostałych kryteriów. |
| **#8 — Eksport danych do CSV / PDF** | Eksport nie jest wdrożony. |
| **#9 — Rejestracja nowych kont w aplikacji mobilnej** | Brakuje mobilnego procesu rejestracji. |
| **#10 — Czytelniejsza weryfikacja OCR** | **Częściowo zrobione:** edycja tekstu i wybór tagów działają; brakuje porównania z oryginalnym zdjęciem. |
| **#11 — Wprowadzanie danych offline i synchronizacja** | Brak lokalnej kolejki i synchronizacji po odzyskaniu internetu. |
| **#19 — Bezpieczne aktualizacje schematu bez usuwania ról** | Pozostaje odrębna rozbieżność definicji ograniczenia bazy, powodująca niebezpieczną propozycję wyczyszczenia tabeli ról. |
| **#20 — Poprawna rola dla każdego konta** | Baza powinna wymuszać prawidłowe przypisanie roli do każdego użytkownika. |
| **#21 — Testy licznika aktywności i usuniętych rekordów** | Potrzebne testy regresji mobilnej historii i powiadomień. |
| **#22 — Przeglądanie aktywności starszej niż 30 zmian** | Brakuje wczytywania starszej aktywności. |

### Stan jakości i weryfikacji

- Ostatnia kompilacja webu i sprawdzenie typów backendu zakończyły się poprawnie.
- API odpowiada poprawnie, a endpointy historii odrzucają niezalogowane żądania.
- Web ma dwa wcześniej istniejące błędy sprawdzania typów w komponentach kalendarza i spinnera.
- Sprawdzenie wizualne ostatniej zmiany obejmowało stronę dostępną bez logowania, **nie pełny przebieg zalogowanego użytkownika**.
- Zapis zmian rekordu, jego tagów i historii nie jest jeszcze jedną niepodzielną operacją — częściowa awaria może pozostawić niespójność.
- W ostatnim sprawdzeniu bazy deweloperskiej znaleziono duplikaty domyślnych raportów. Zapobieganie kolejnym duplikatom poprawiono, ale istniejących danych nie usuwano.
- **Nie potwierdzałem aktualnego stanu publikacji produkcyjnej.** Scalenie zadania nie oznacza automatycznie wdrożenia go użytkownikom produkcyjnym.

---

# 5. Propozycje nowych zadań — szkice

Poniższe propozycje nie dublują istniejących planów. Są szkicami do wyboru, **nie zostały dodane do kolejki ani rozpoczęte**.

## A. Kreator definicji raportów w webie
**Priorytet: wysoki**

**Cel:** administrator tworzy raport bez ręcznej pracy z bazą lub API.

**Gotowe, gdy:**
- można utworzyć, edytować i usunąć definicję raportu;
- formularz pozwala wybrać typ raportu i jego parametry;
- przed zapisem można podejrzeć wynik;
- operacje zachowują istniejącą historię zmian.

**Poza zakresem:** dowolne zapytania SQL i zaawansowany projektant raportów.

## B. Pełniejsze przeglądanie rekordów na telefonie
**Priorytet: wysoki**

**Cel:** telefon nie ogranicza użytkownika do pierwszych 50 rekordów mobilnych.

**Gotowe, gdy:**
- można wczytywać kolejne rekordy;
- dostępne są filtry tagów, dat i źródła;
- użytkownik może przełączyć widok rekordów mobilnych na wszystkie dostępne rekordy;
- odświeżanie zachowuje wybrane filtry.

**Poza zakresem:** wyszukiwanie tekstowe z zadania #6 i offline z zadania #11.

## C. Edycja rekordów i interfejs zgodny z rolą na telefonie
**Priorytet: wysoki**

**Cel:** operator poprawia dane w miejscu ich zebrania, a użytkownik tylko do odczytu nie widzi niedostępnych akcji.

**Gotowe, gdy:**
- administrator i operator mogą zmieniać tytuł, treść i tagi;
- administrator może usunąć rekord po potwierdzeniu;
- niedozwolone akcje są ukryte;
- zapisane zmiany pojawiają się w historii.

**Poza zakresem:** zarządzanie kontami i rolami z telefonu.

## D. Trwałe załączniki do rekordów
**Priorytet: średni**

**Cel:** zachować oryginalny dokument jako materiał źródłowy.

**Gotowe, gdy:**
- zdjęcie można zapisać przy rekordzie;
- uprawniony użytkownik otwiera je z webu i telefonu;
- istnieją limity rozmiaru i obsługiwanych formatów;
- ustalona jest zasada przechowywania załączników po usunięciu rekordu.

**Poza zakresem:** samo usprawnienie ekranu porównania OCR z zadania #10.

## E. Spójny zapis rekordu, tagów i historii
**Priorytet: bardzo wysoki — niezawodność**

**Cel:** uniknąć częściowego zapisu danych i niepełnego audytu.

**Gotowe, gdy:**
- rekord, powiązania tagów i historia zapisują się razem albo nie zapisują się wcale;
- błąd nie pozostawia częściowo zmienionego rekordu;
- równoczesne edycje mają ustalone zachowanie;
- testy potwierdzają obsługę awarii i brak wpisów dla pozornych zmian.

**Poza zakresem:** synchronizacja offline.

## F. Wspólny dziennik zmian rekordów, tagów i raportów
**Priorytet: średni**

**Cel:** przeglądać zmiany całego systemu w jednym miejscu.

**Gotowe, gdy:**
- dziennik obejmuje wszystkie trzy rodzaje obiektów;
- można filtrować po rodzaju zdarzenia, dacie i autorze;
- można przejść do historii konkretnego obiektu, również usuniętego;
- zakres informacji respektuje uprawnienia użytkownika.

**Poza zakresem:** push, e-mail i samo rozszerzenie obecnego panelu aktywności z zadania #22.

---

# 6. Rekomendowana kolejność

1. **Niezawodność:** zadania #19 i #20, spójny zapis rekordów oraz uporządkowanie błędów typów.
2. **Codzienna użyteczność webu:** wyszukiwanie #6, eksport #8 i kreator raportów.
3. **Praca mobilna:** rejestracja #9, pełniejsza lista i edycja rekordów.
4. **Praca terenowa:** weryfikacja OCR #10, załączniki i offline #11.
5. **Kontrola zmian:** testy #21, starsza aktywność #22 i wspólny dziennik audytu.

Najpierw warto też uporządkować szkic **#7 — Historia zmian i powiadomienia o rekordach** oraz zawęzić **#10 — Czytelniejsza weryfikacja OCR**, aby plan nie przedstawiał istniejących funkcji jako niezrealizowanych.

Czy mam przygotować szczegółowe kryteria akceptacji dla trzech najpilniejszych propozycji: spójnego zapisu danych, kreatora raportów i edycji rekordów na telefonie?