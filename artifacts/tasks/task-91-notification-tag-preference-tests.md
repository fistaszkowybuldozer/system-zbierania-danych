# Task #91 — Sprawdź zapis i odświeżenie filtrów tagów w obu aplikacjach

Status przy zapisie: Drafts
Zależności: #69

---

## What & Why
API ma testy filtrowania listy, licznika i kursora, ale brakuje automatycznych testów interakcji w ustawieniach web i mobile. Testy ochronią przed rozjazdem klientów.

## Done looks like
- Test web i mobile potwierdza włączenie i wyłączenie tagu oraz wysłanie pełnej listy wybranych identyfikatorów.
- Po ponownym wejściu ustawienia odzwierciedlają zapisany wybór.
- Pusta lista pozostaje widoczna jako wybór wszystkich tagów.

## Relevant files
- artifacts/web-app/src/pages/notification-settings.tsx
- artifacts/mobile-app/app/notification-settings.tsx
- testy ustawień powiadomień w obu aplikacjach
