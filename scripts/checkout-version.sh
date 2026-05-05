#!/bin/bash
set -e

if [ $# -lt 1 ]; then
  echo "Użycie: ./scripts/checkout-version.sh <tag>"
  echo "Przykład: ./scripts/checkout-version.sh v1.0.0"
  echo ""
  echo "Dostępne wersje:"
  git tag --sort=-version:refname 2>/dev/null | head -20 || echo "(brak tagów)"
  exit 1
fi

VERSION=$1

if ! git tag | grep -q "^$VERSION$"; then
  echo "Tag $VERSION nie znaleziony lokalnie — pobieram z GitHub..."
  git fetch origin --tags
fi

if ! git tag | grep -q "^$VERSION$"; then
  echo "Błąd: Tag $VERSION nie istnieje"
  echo ""
  echo "Dostępne wersje:"
  git tag --sort=-version:refname | head -20
  exit 1
fi

echo "Przełączam na wersję $VERSION..."
git checkout "$VERSION"

echo ""
echo "✓ Jesteś teraz na wersji $VERSION (tryb detached HEAD)"
echo "  Kod jest tylko do odczytu — zmiany nie będą zapisane."
echo "  Aby wrócić do głównej gałęzi: git checkout main"
