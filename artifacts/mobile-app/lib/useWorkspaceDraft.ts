import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuth } from "@clerk/expo";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useWorkspace } from "./WorkspaceProvider";

const writes = new Map<string, Promise<unknown>>();
export function useWorkspaceDraft<T extends object>(name: string, initial: T) {
  const { userId } = useAuth();
  const { workspaceId } = useWorkspace();
  const key = `draft:v1:${userId}:${workspaceId}:${name}`;
  const [draft, setDraft] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initialRef = useRef(initial);
  const cleared = useRef(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      await writes.get(key);
      const raw = await AsyncStorage.getItem(key);
      if (!active) return;
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        setDraft({ ...initialRef.current, ...parsed });
      }
      setReady(true);
    })().catch(() => { if (active) setError("Nie można odczytać szkicu. Nie nadpisano zapisanych danych."); });
    return () => { active = false; };
  }, [key]);
  useEffect(() => {
    if (!ready || cleared.current) return;
    const work = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(() =>
      AsyncStorage.setItem(key, JSON.stringify(draft)));
    writes.set(key, work);
    void work.catch(() => setError("Nie udało się zapisać szkicu na urządzeniu."));
  }, [draft, key, ready]);
  const clear = async () => {
    cleared.current = true;
    const work = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(() => AsyncStorage.removeItem(key));
    writes.set(key, work);
    try { await work; } catch { setError("Nie udało się usunąć zapisanego szkicu."); }
  };
  return { draft, setDraft: setDraft as Dispatch<SetStateAction<T>>, ready, error, clear };
}
