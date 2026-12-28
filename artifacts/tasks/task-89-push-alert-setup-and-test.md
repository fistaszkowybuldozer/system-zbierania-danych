# Task #89 — Dokończ konfigurację i sprawdź alerty push

Status przy zapisie: Drafts
Zależności: #68

---

## What & Why
Alerty push są zaimplementowane, ale aplikacja nie ma jeszcze utworzonego projektu Expo/EAS, więc nie ma wymaganego identyfikatora do rejestracji tokenów. Integracyjne testy API również wymagają bezpiecznego środowiska deweloperskiego; obecne środowisko blokuje je jako produkcyjne.

## Done looks like
- Projekt Expo/EAS zostaje utworzony lub połączony, a jego prawidłowy identyfikator trafia do statycznego app.json.
- Testy integracyjne API uruchamiają się na izolowanej bazie deweloperskiej i potwierdzają filtrowanie odbiorców, preferencje zdarzeń, wykluczenie autora oraz obsługę braku tokenu.
- Na fizycznym iOS i Androidzie zgoda, rejestracja tokenu i dostarczenie alertu są potwierdzone.
- Brak zgody, tokenu albo dostępności Expo nie blokuje aktywności w aplikacji.

## Out of scope
- Dostarczanie alertów na wielu urządzeniach tego samego konta; śledzi to osobne zadanie.

## Steps
1. Utwórz lub połącz projekt Expo/EAS w obsługiwanym przepływie Replit i przekaż jego ID, aby dodać je do konfiguracji mobilnej.
2. Uruchom testy integracyjne na bezpiecznej, nieprodukcyjnej bazie i popraw ewentualne błędy.
3. Po gotowości użytkownika wykonaj testy push na fizycznych urządzeniach iOS oraz Android.

## Relevant files
- artifacts/mobile-app/app.json
- artifacts/mobile-app/app/notification-settings.tsx
- artifacts/api-server/src/routes/notifications.ts
- artifacts/api-server/src/lib/record-push-notifications.ts
- artifacts/api-server/src/test/notifications.test.ts
- artifacts/mobile-app/tests/DEVICE-TEST-QUEUE.md
