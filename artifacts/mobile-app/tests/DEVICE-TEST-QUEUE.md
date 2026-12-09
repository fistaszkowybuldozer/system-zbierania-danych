# Kolejka testów na urządzeniach mobilnych

Testy z tej listy wykonujemy dopiero wtedy, gdy użytkownik wyraźnie da znać,
że jest gotowy. Do tego czasu nie uruchamiamy ich na telefonie ani emulatorze.
Nowe testy urządzeniowe dopisujemy tutaj, zamiast wykonywać od razu.

## Oczekujące

### Alerty push dla aktywności rekordów

- **Status:** oczekuje na gotowość użytkownika; niezweryfikowany na urządzeniu.
- **Zakres:** włączyć alerty na fizycznym urządzeniu iOS oraz Android, sprawdzić
  prośbę i zmianę zgody systemowej, wysłanie tokenu, alerty dla włączonych typów
  zdarzeń, pominięcie własnych zmian oraz działanie aktywności bez tokenu.
- **Platformy:** fizyczne iOS i Android; wersja aplikacji musi mieć dostępny
  identyfikator projektu Expo.
- **Instrukcja i kryteria akceptacji:** alert dociera po zmianie rekordu z innego
  konta; wyłączone typy i własne zmiany nie generują alertów; po odmowie zgody
  lub wyłączeniu push aktywność w aplikacji nadal działa.
- **Wynik:** oczekuje na zgodę użytkownika na rozpoczęcie testów.

### Odzyskiwanie offline po zmianach uwierzytelniania

- **Status:** oczekuje na gotowość użytkownika; niezweryfikowany na urządzeniu.
- **Decyzja użytkownika (2026-10-29):** test izolacji kont A → B → A odłożony
  na później. Nie kontynuować bez ponownej, wyraźnej decyzji użytkownika.
  Nie wykonano testu na iPhonie ani Androidzie i nie sporządzono raportów
  wynikowych; zamknięcie bieżącego zadania nie oznacza zaliczenia testów.
- **Zakres:** rzeczywiste logowanie online, zapis zasobów Clerk, wymuszone
  zamknięcie i start w trybie samolotowym, zapis wielu rekordów, ponowne
  uruchomienie i synchronizacja dokładnie jednego rekordu na zapis; unieważnienie
  sesji A przy oczekujących zapisach i odzyskanie ich po ponownym logowaniu;
  przełączenie A → B → A z zimnymi startami oraz potwierdzeniem izolacji kolejek
  i danych między kontami.
- **Platformy:** fizyczne iOS i Android.
- **Instrukcja i kryteria akceptacji:** `offline-native/README.md`.
- **Automatyzacja:** `offline-native/flows/` oraz
  `offline-native/server-count.sql`.
- **Wynik:** osobny, zanonimizowany raport dla iOS i Androida do uzupełnienia po
  uruchomieniu testu; do tego czasu test pozostaje niezweryfikowany.

### Lokalizacja dokumentu: zapis i synchronizacja

- **Status:** oczekuje na gotowość użytkownika; nie uruchamiano testów na telefonach.
- **Platformy:** fizyczne iOS i Android.
- **Warunki:** konta operatora, administratora i odbiorcy; dostęp do web dla drugiej sesji.
- **Instrukcja:** jako operator dodaj lokalizację ręcznie i po skanowaniu; uruchom aplikację ponownie offline, a następnie zsynchronizuj. Otwórz rekord w obu aplikacjach. Zmień i wyczyść opis, porównaj historię. Zmień rekord w web podczas edycji mobilnej i sprawdź konflikt oraz oba sposoby jego rozwiązania. Powtórz edycję jako administrator; jako odbiorca sprawdź brak możliwości edycji.
- **Kryteria:** identyczny opis po restarcie i synchronizacji, jeden rekord na zapis, historia wartości przed/po, brak cichego nadpisania konfliktu. Tekst `<b>USB</b>` i `file:///USB/folder` pozostaje tekstem, bez otwierania plików.

### Wersjonowane formularze i formatowane pola

- **Status:** oczekuje na gotowość użytkownika; nie uruchamiano testów na telefonach.
- **Platformy:** fizyczne iOS i Android, Expo Go.
- **Warunki:** administrator publikuje typ zawierający tekst, liczbę, textarea, select, multiselect, datę, termin i tekst formatowany; operator ma dostęp do tej samej przestrzeni.
- **Instrukcja:** wypełnij formularz mobilny, sprawdź natywne pickery i formatowanie, podejrzyj i dopisz szablon bez utraty istniejącego opisu. Przejdź offline, zamknij aplikację, otwórz szkic i zapisz go do kolejki. W web opublikuj wersję bez jednego pola. Zsynchronizuj stary szkic, otwórz i edytuj rekord. Powtórz po wycofaniu starej wersji (nowy zapis ma pozostać w kolejce z błędem; istniejący rekord pozostaje edytowalny). Wprowadź konflikt edycji w web; sprawdź zachowanie pól przy wczytaniu aktualnej wersji i ponownym zastosowaniu szkicu.
- **Kryteria:** wartości i numer wersji przetrwały restart; nowe wersje nie zmieniają starych obiektów; żaden skrypt nie wykonuje się; daty kalendarzowe nie przesuwają dnia, termin zachowuje chwilę i strefę; wymagane pola i opcje są walidowane; kolejka nie zmienia klucza po niepewnej próbie zapisu; konta i przestrzenie nie dzielą szkiców.
- **Automatyzacja:** wspólna walidacja, testy API, kolejka offline i test formularzy w Chromium nie zastępują sprawdzenia natywnych pickerów, klawiatury i magazynu na urządzeniu.

### Foldery, sprawy i powiązania rekordów

- **Status:** oczekuje na gotowość użytkownika; nie uruchamiano testów na telefonach.
- **Platformy:** fizyczne iOS i Android, Expo Go.
- **Warunki:** operator, administrator i odbiorca w tej samej przestrzeni; druga przestrzeń z innymi danymi; co najmniej 25 rekordów (więcej niż jedna strona), w tym rekordy z typem obiektu i bez; typ obiektu z szablonem sprawy oraz wycofana starsza wersja.
- **Instrukcja:** na liście rekordów otwórz Sprawy (`open-cases`). Utwórz folder, podfolder, zmień nazwę i przenieś podfolder (`folder-actions-*`). Zarchiwizuj folder; przed potwierdzeniem sprawdź komunikat i liczby z serwera (`impact-preview`), potem przywróć. Spróbuj usunąć niepusty folder (przycisk zablokowany lub odrzucenie), przenieś zawartość i usuń pusty. Utwórz sprawę z formularzem: opis wypełnia się z szablonu; wpisz własny opis i zmień pola — opis nie może zostać nadpisany (`case-template-blocked`), dopisanie z podglądu zachowuje tekst. Powiąż rekordy z drugiej strony wyboru (`picker-next`) jako dokument i obiekt; obiekt niedostępny dla rekordu bez typu. Otwórz rekord i sprawdź sekcję `record-cases` oraz przejście do sprawy. Zarchiwizuj sprawę (powiązania zostają), przywróć, usuń. W web zmień sprawę podczas edycji mobilnej i zapisz na telefonie (konflikt 409 wczytuje aktualny formularz). Edytuj sprawę przypiętą do wycofanej wersji formularza. Przełącz przestrzeń w trakcie edycji. Jako odbiorca sprawdź brak przycisków edycji.
- **Kryteria:** brak kopiowania plików; liczby i komunikat skutków widoczne przed potwierdzeniem; brak liczników ukrytych powiązań; ręczny opis nigdy nie jest nadpisany; konflikt nie nadpisuje cudzej zmiany; po przełączeniu przestrzeni brak danych i szkicu formularza z poprzedniej; klawiatura nie zasłania pól opisu i notatek; czytnik ekranu odczytuje etykiety przycisków.
- **Automatyzacja:** testy czystych funkcji (`artifacts/web-app/src/lib/cases.test.ts`) i API nie zastępują sprawdzenia natywnych arkuszy, klawiatury i nawigacji.

### Załączniki i wersje dokumentów

- **Status:** oczekuje na gotowość użytkownika; nie uruchamiano testów na telefonach.
- **Platformy:** fizyczne iOS i Android, Expo Go.
- **Warunki:** konta operatora, administratora i odbiorcy w tej samej przestrzeni; plik PDF/obraz oraz duży plik audio/wideo (>100 MiB); rekord ze starszym zdjęciem źródłowym OCR powiązany z dwiema sprawami.
- **Instrukcja:** w szczegółach rekordu i w widoku powiązanej sprawy (`case-link-files-*`) dodaj wiele plików naraz, w tym plik >100 MiB, oraz dodaj nową wersję istniejącego załącznika (także dla załącznika OCR). Podczas potwierdzania (`complete`) włącz tryb samolotowy, wróć online i użyj przycisku „Ponów”. Pobierz i udostępnij oryginał przez natywny arkusz udostępniania. Odłącz rekord od jednej sprawy i sprawdź dostępność plików w drugiej. Spróbuj usunąć wersję pliku (potwierdzenie) oraz sprawdź blokadę usunięcia zdjęcia OCR osobno. Jako odbiorca sprawdź pobieranie i brak przycisków dodawania/usuwania.
- **Kryteria:** brak wyczerpania pamięci przy liczeniu SHA-256 i wysyłaniu pliku >100 MiB; ponowienie po niepewnym potwierdzeniu nie tworzy duplikatu wersji; odłączenie sprawy nie usuwa współdzielonego pliku; zdjęcie OCR pozostaje dostępne; po udostępnieniu oryginał ma poprawną nazwę i zawartość.
- **Automatyzacja:** testy API (`document-versions.test.ts`) i testy webowych pomocników (`attachments.test.ts`) nie zastępują natywnego wyboru plików, strumieniowego hashowania i arkusza udostępniania na iOS/Android.

## Zasada dodawania kolejnych testów

### Przestrzenie, role i cofnięty dostęp

- **Status:** oczekuje na gotowość użytkownika; nie uruchamiano na telefonach.
- **Platformy:** fizyczne iOS i Android.
- **Warunki:** konto operatora w dwóch przestrzeniach, drugie konto bez dostępu oraz administrator w web.
- **Instrukcja:** zapisz osobne szkice w obu przestrzeniach offline, wymuś zamknięcie i uruchom ponownie. Wróć online i sprawdź przestrzeń docelową oraz jeden zapis na szkic. W trakcie oczekującej synchronizacji odbierz członkostwo, a następnie przywróć je. Przełącz konta i przestrzenie; sprawdź też odebranie grupy, zmianę roli oraz regułę ograniczającą dokument i jego zdjęcie.
- **Kryteria:** żadnych cudzych rekordów, zdjęć, tagów ani liczników; po odmowie brak dalszych zapisów; lokalne szkice i pierwotne klucze ponowienia pozostają. Otwarty przegląd OCR nigdy nie kopiuje treści do innej przestrzeni. Po przywróceniu dostępu użytkownik może wrócić do właściwego szkicu.
- **Automatyzacja:** testy API dwóch przestrzeni i testy mobilnych kolejek wykonują część scenariusza bez urządzeń. Nie zastępują sprawdzenia natywnego magazynu i logowania.

Każdy nowo wymagany test na urządzeniu mobilnym dopisujemy do sekcji
„Oczekujące” wraz z platformą, zależnościami, kryteriami zaliczenia i odnośnikiem
do instrukcji. Zmieniamy status na wykonywany dopiero po tym, jak użytkownik
potwierdzi gotowość do rozpoczęcia testów.
