# Kolejka testów na urządzeniach mobilnych

Testy z tej listy wykonujemy dopiero wtedy, gdy użytkownik wyraźnie da znać,
że jest gotowy. Do tego czasu nie uruchamiamy ich na telefonie ani emulatorze.
Nowe testy urządzeniowe dopisujemy tutaj, zamiast wykonywać od razu.

## Oczekujące

### Odzyskiwanie offline po zmianach uwierzytelniania

- **Status:** oczekuje na gotowość użytkownika; niezweryfikowany na urządzeniu.
- **Zakres:** rzeczywiste logowanie online, zapis zasobów Clerk, wymuszone
  zamknięcie i start w trybie samolotowym, zapis wielu rekordów, ponowne
  uruchomienie i synchronizacja dokładnie jednego rekordu na zapis; wygasła
  sesja; zmiana konta i izolacja danych.
- **Platformy:** fizyczne iOS i Android.
- **Instrukcja i kryteria akceptacji:** `offline-native/README.md`.
- **Automatyzacja:** `offline-native/flows/` oraz
  `offline-native/server-count.sql`.
- **Wynik:** do uzupełnienia po uruchomieniu testu.

## Zasada dodawania kolejnych testów

Każdy nowo wymagany test na urządzeniu mobilnym dopisujemy do sekcji
„Oczekujące” wraz z platformą, zależnościami, kryteriami zaliczenia i odnośnikiem
do instrukcji. Zmieniamy status na wykonywany dopiero po tym, jak użytkownik
potwierdzi gotowość do rozpoczęcia testów.
