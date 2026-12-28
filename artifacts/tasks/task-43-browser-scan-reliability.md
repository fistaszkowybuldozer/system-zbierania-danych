# Task #43 — Keep browser scan checks from failing after successful tests

Status przy zapisie: Drafts
Zależności: #32

---

The existing artifacts/mobile-app/tests/scan-browser/run.mjs can pass every scan→verify→save→list assertion but exit unsuccessfully because Chromium is still writing its temporary profile when cleanup removes it (ENOTEMPTY). The default Chromium wrapper also failed to expose its DevTools socket in this workspace, while the installed Playwright Chromium executable ran the assertions successfully. Make process shutdown/cleanup deterministic and browser executable selection reliable, retaining genuine assertion failures and portable configuration. Verify pnpm --filter @workspace/mobile-app test:scan-browser exits zero after successful assertions and still reports browser startup or app failures clearly. Do not alter production UI or weaken tests.
