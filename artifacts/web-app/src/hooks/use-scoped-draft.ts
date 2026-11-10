import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/lib/workspace-context";

export function useScopedDraft<T extends object>(name: string, initial: T) {
  const { accountId, selectedId } = useWorkspace();
  const key = `draft:v1:${accountId}:${selectedId}:${name}`;
  const [error, setError] = useState<string | null>(null);
  const unreadable = useRef(false);
  const [draft, setDraft] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { ...initial, ...parsed } : initial;
    } catch { unreadable.current = true; return initial; }
  });
  const cleared = useRef(false);
  useEffect(() => {
    if (cleared.current) return;
    if (unreadable.current) {
      setError("Nie można odczytać zapisanego szkicu. Nie nadpisano danych w przeglądarce.");
      return;
    }
    try { sessionStorage.setItem(key, JSON.stringify(draft)); }
    catch { setError("Nie można zachować szkicu w przeglądarce. Skopiuj treść przed zmianą przestrzeni."); }
  }, [draft, key]);
  const clear = () => {
    try { sessionStorage.removeItem(key); cleared.current = true; }
    catch { setError("Nie można usunąć zapisanego szkicu."); }
  };
  return { draft, setDraft, error, clear };
}
