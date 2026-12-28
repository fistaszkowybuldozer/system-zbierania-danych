# Task #36 — Usuń ostrzeżenia zgodności pakietów Expo bez zmiany wersji SDK

Status przy zapisie: Drafts
Zależności: #28

---

Metro działa, ale zgłasza niezgodność poprawek pakietów: Expo 54.0.34 zamiast ~54.0.37, expo-constants 18.0.13 zamiast ~18.0.14, expo-font 14.0.11 zamiast ~14.0.12 i expo-router 6.0.23 zamiast ~6.0.24. W artifacts/mobile-app/package.json i pnpm-lock.yaml wyrównaj zależności do istniejącego SDK 54, bez migracji SDK i bez zmian uwierzytelniania. Read expo and package-management skills; sprawdź expo install --check i expo-doctor, zrestartuj istniejący zarządzany workflow, potwierdź działający publiczny podgląd i bundle.
