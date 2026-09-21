import type { RecordHistoryEntry } from "@workspace/api-client-react";

/** Display name for the user who performed a history event, with graceful fallbacks. */
export function historyActorName(entry: RecordHistoryEntry): string {
  const fullName = [entry.userFirstName, entry.userLastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (fullName) return fullName;
  if (entry.userEmail) return entry.userEmail;
  return "System";
}

/** Gender-neutral impersonal verb for the action (matches existing app conventions like "Zapisano zmiany"). */
export function historyActionVerb(entry: RecordHistoryEntry): string {
  switch (entry.action) {
    case "created":
      return "Utworzono";
    case "deleted":
      return "Usunięto";
    case "updated":
      return "Zaktualizowano";
    default:
      return "Zmieniono";
  }
}

/** e.g. "Utworzono przez Jan Kowalski" — grammatically gender-neutral attribution line. */
export function historyAttributionLine(entry: RecordHistoryEntry): string {
  return `${historyActionVerb(entry)} przez ${historyActorName(entry)}`;
}

function truncate(text: string, max = 60): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return `${trimmed.slice(0, max)}`;
  return `${trimmed.slice(0, max)}…`;
}

/** Human-readable lines describing exactly what changed in an "updated" entry. */
export function historyChangeDetails(entry: RecordHistoryEntry): string[] {
  const changes = entry.changes;
  if (!changes) return [];
  const details: string[] = [];
  if (changes.title) {
    details.push(
      `Tytuł: „${truncate(changes.title.from)}” → „${truncate(changes.title.to)}”`,
    );
  }
  if (changes.content) {
    details.push("Treść została zaktualizowana");
  }
  if (changes.tags) {
    if (changes.tags.added.length > 0) {
      details.push(`Dodano tagi: ${changes.tags.added.join(", ")}`);
    }
    if (changes.tags.removed.length > 0) {
      details.push(`Usunięto tagi: ${changes.tags.removed.join(", ")}`);
    }
  }
  return details;
}
