#!/bin/bash
set -e

if [ -z "$GITHUB_TOKEN" ]; then
  echo "Błąd: Brak zmiennej GITHUB_TOKEN"
  exit 1
fi

REPO_URL="https://fistaszkowybuldozer:${GITHUB_TOKEN}@github.com/fistaszkowybuldozer/system-zbierania-danych.git"

git config user.email "fistaszkowybuldozer@users.noreply.github.com"
git config user.name "Fistaszkowy Buldożer"

if git remote | grep -q "^origin$"; then
  echo "Aktualizuję remote origin..."
  git remote set-url origin "$REPO_URL"
else
  echo "Dodaję remote origin..."
  git remote add origin "$REPO_URL"
fi

echo "Wypychanie kodu na GitHub (branch: main)..."
git push -u origin main

echo ""
echo "Gotowe! Kod wypchnięty na:"
echo "  https://github.com/fistaszkowybuldozer/system-zbierania-danych"
