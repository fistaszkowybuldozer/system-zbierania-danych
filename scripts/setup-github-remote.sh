#!/bin/bash
set -e

# Pomocniczy skrypt do weryfikacji połączenia z GitHub.
# Nie wymaga modyfikacji .git/config — używa tokenu w URL.
# Uruchom raz, aby sprawdzić, czy GITHUB_TOKEN działa poprawnie.

if [ -z "$GITHUB_TOKEN" ]; then
  echo "Blad: Brak zmiennej GITHUB_TOKEN w Replit Secrets"
  exit 1
fi

REPO_URL="https://fistaszkowybuldozer:${GITHUB_TOKEN}@github.com/fistaszkowybuldozer/system-zbierania-danych.git"

echo "Sprawdzam polaczenie z GitHub..."
GIT_TERMINAL_PROMPT=0 git --no-optional-locks ls-remote "$REPO_URL" HEAD 2>&1 | grep -q "HEAD" && echo "Polaczenie OK" || echo "Blad polaczenia"

echo ""
echo "Repozytorium: https://github.com/fistaszkowybuldozer/system-zbierania-danych"
echo "Aby wypchnac kod: ./scripts/release.sh v1.0.0 \"Opis wersji\""
