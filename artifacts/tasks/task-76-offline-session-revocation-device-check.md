# Task #76 — Sprawdź zachowanie oczekujących zapisów po unieważnieniu sesji

Status przy zapisie: Drafts
Zależności: #57

---

## Cel
Dokończyć odłożoną weryfikację na fizycznym iPhonie i urządzeniu Android.

## Kryteria ukończenia
- Użyć osobnego builda testowego, konta A i izolowanego środowiska deweloperskiego.
- Unieważnić wyłącznie sesję testową A, gdy trzy zapisy pozostają w kolejce.
- Potwierdzić brak zapisów na serwerze przed ponownym zalogowaniem, zachowanie lokalnej kolejki i dokładnie jeden zapis każdego rekordu po ponownym zalogowaniu na A.
- Zachować osobny zanonimizowany raport dla iOS i Androida.

## Materiały
- `artifacts/mobile-app/tests/offline-native/README.md` — scenariusz 2 i warunki bezpieczeństwa.
- `artifacts/mobile-app/tests/offline-native/server-count.sql` — niezależny odczyt liczby i właściciela rekordów.
- `artifacts/mobile-app/tests/DEVICE-TEST-QUEUE.md` — status gotowości i raporty.
