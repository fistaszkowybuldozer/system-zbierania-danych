# Task #35 — Wykrywaj błędne przekierowanie podglądu mobilnego przed wydaniem

Status przy zapisie: Drafts
Zależności: #28

---

Dodaj automatyczny test uruchomieniowy konfiguracji i publicznego routingu mobilnego. HTTP 200 nie wystarcza: domena Expo może zwracać stronę Vite aplikacji webowej. Sprawdzaj /status = packager-status:running, manifest iOS wskazujący aplikację mobilną, publicznie dostępny bundle oraz osobne odpowiedzi web i API. Relevant files: .replit, artifacts/mobile-app/package.json, artifacts/mobile-app/.replit-artifact/artifact.toml. Test powinien wykrywać ponowne wprowadzenie serwera odpowiadającego tylko ok, dublowanie usług lub pominięcie PORT. Read workflows, artifacts and validation skills; nie uruchamiaj dodatkowych kopii usług.
