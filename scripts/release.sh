#!/bin/bash
set -e

if [ $# -lt 2 ]; then
  echo "Użycie: ./scripts/release.sh <wersja> <opis>"
  echo "Przykład: ./scripts/release.sh v1.0.0 \"Pierwsza wersja\""
  exit 1
fi

VERSION=$1
DESCRIPTION=$2

if ! echo "$VERSION" | grep -qE '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "Błąd: Wersja musi być w formacie vX.Y.Z (np. v1.0.0)"
  exit 1
fi

if git tag | grep -q "^$VERSION$"; then
  echo "Błąd: Tag $VERSION już istnieje"
  exit 1
fi

echo "Dodawanie wszystkich zmian..."
git add -A

if git diff --cached --quiet; then
  echo "Brak zmian do commitowania"
else
  echo "Commitowanie: release: $VERSION — $DESCRIPTION"
  git commit -m "release: $VERSION — $DESCRIPTION"
fi

echo "Tworzenie tagu $VERSION..."
git tag -a "$VERSION" -m "$DESCRIPTION"

echo "Wypychanie na GitHub..."
git push origin main
git push origin "$VERSION"

echo ""
echo "✓ Wersja $VERSION wydana pomyślnie"
echo "  Opis: $DESCRIPTION"
echo "  Gałąź main i tag wypchnięte na GitHub"
