#!/bin/bash
set -e

if [ $# -lt 2 ]; then
  echo "Uzycie: ./scripts/release.sh <wersja> <opis>"
  echo "Przyklad: ./scripts/release.sh v1.0.0 \"Pierwsza wersja\""
  exit 1
fi

VERSION=$1
DESCRIPTION=$2

if ! echo "$VERSION" | grep -qE '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Blad: Wersja musi byc w formacie vX.Y.Z (np. v1.0.0)"
  exit 1
fi

if git --no-optional-locks tag | grep -q "^$VERSION$"; then
  echo "Blad: Tag $VERSION juz istnieje"
  exit 1
fi

if [ -z "$GITHUB_TOKEN" ]; then
  echo "Blad: Brak zmiennej GITHUB_TOKEN w Replit Secrets"
  exit 1
fi

REPO_URL="https://fistaszkowybuldozer:${GITHUB_TOKEN}@github.com/fistaszkowybuldozer/system-zbierania-danych.git"

echo "Dodawanie wszystkich zmian..."
git add -A

if git diff --cached --quiet; then
  echo "Brak zmian do commitowania"
else
  echo "Commitowanie: release: $VERSION - $DESCRIPTION"
  git commit -m "release: $VERSION - $DESCRIPTION"
fi

echo "Tworzenie tagu $VERSION..."
git tag -a "$VERSION" -m "$DESCRIPTION"

echo "Wypychanie na GitHub..."
GIT_TERMINAL_PROMPT=0 git --no-optional-locks push "$REPO_URL" main
GIT_TERMINAL_PROMPT=0 git --no-optional-locks push "$REPO_URL" "$VERSION"

echo ""
echo "Wersja $VERSION wydana pomyslnie!"
echo "  Opis: $DESCRIPTION"
echo "  https://github.com/fistaszkowybuldozer/system-zbierania-danych/releases/tag/$VERSION"
