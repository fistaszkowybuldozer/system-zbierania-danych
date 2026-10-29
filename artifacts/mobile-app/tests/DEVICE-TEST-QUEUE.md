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

## Zasada dodawania kolejnych testów

Każdy nowo wymagany test na urządzeniu mobilnym dopisujemy do sekcji
„Oczekujące” wraz z platformą, zależnościami, kryteriami zaliczenia i odnośnikiem
do instrukcji. Zmieniamy status na wykonywany dopiero po tym, jak użytkownik
potwierdzi gotowość do rozpoczęcia testów.
