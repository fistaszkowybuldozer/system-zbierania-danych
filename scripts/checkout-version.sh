#!/bin/bash
set -e

if [ $# -lt 1 ]; then
  echo "Uzycie: ./scripts/checkout-version.sh <tag>"
  echo "Przyklad: ./scripts/checkout-version.sh v1.0.0"
  echo ""
  echo "Dostepne wersje:"
  git --no-optional-locks tag --sort=-version:refname 2>/dev/null | head -20 || echo "(brak tagow)"
  exit 1
fi

VERSION=$1

if ! git --no-optional-locks tag | grep -q "^$VERSION$"; then
  echo "Tag $VERSION nie znaleziony lokalnie - pobieram z GitHub..."
  if [ -n "$GITHUB_TOKEN" ]; then
    REPO_URL="https://fistaszkowybuldozer:${GITHUB_TOKEN}@github.com/fistaszkowybuldozer/system-zbierania-danych.git"
    GIT_TERMINAL_PROMPT=0 git --no-optional-locks fetch "$REPO_URL" --tags
  else
    GIT_TERMINAL_PROMPT=0 git --no-optional-locks fetch "https://github.com/fistaszkowybuldozer/system-zbierania-danych.git" --tags
  fi
fi

if ! git --no-optional-locks tag | grep -q "^$VERSION$"; then
  echo "Blad: Tag $VERSION nie istnieje"
  echo ""
  echo "Dostepne wersje:"
  git --no-optional-locks tag --sort=-version:refname | head -20
  exit 1
fi

echo "Przelaczam na wersje $VERSION..."
git checkout "$VERSION"

echo ""
echo "Jestes teraz na wersji $VERSION (tryb detached HEAD)"
echo "  Kod jest tylko do odczytu - zmiany nie beda zapisane."
echo "  Aby wrocic do glownej galezi: git checkout main"
