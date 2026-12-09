import type { RecordHistoryEntry } from "@workspace/api-client-react";
import { PRIORITY_LABELS } from "@/lib/work";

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

/** Human-readable lines describing exactly what changed in an "updated" entry. */
export function historyChangeDetails(entry: RecordHistoryEntry): string[] {
  const changes = entry.changes;
  if (!changes) return [];
  const details: string[] = [];
  if (changes.location) details.push(`Lokalizacja: „${changes.location.from || "Nie podano"}” → „${changes.location.to || "Nie podano"}”`);
  if (changes.assignee) details.push(`Odpowiedzialny: ${changes.assignee.from || "Nieprzypisane"} → ${changes.assignee.to || "Nieprzypisane"}`);
  if (changes.dueAt) {
    const showDue = (value: string | null) => {
      if (!value) return "Bez terminu";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return "Termin nieznany";
      try {
        const formatted = new Intl.DateTimeFormat("pl-PL", {
          timeZone: changes.dueAt?.timezone || "UTC",
          dateStyle: "short",
          timeStyle: "short",
        }).format(date);
        return `${formatted}${changes.dueAt?.timezone ? ` (${changes.dueAt.timezone})` : ""}`;
      } catch {
        return date.toLocaleString("pl-PL");
      }
    };
    details.push(`Termin: ${showDue(changes.dueAt.from)} → ${showDue(changes.dueAt.to)}`);
  }
  if (changes.priority) {
    const priorityLabel = (value: string | null) =>
      value && value in PRIORITY_LABELS
        ? PRIORITY_LABELS[value as keyof typeof PRIORITY_LABELS]
        : "Brak";
    details.push(`Priorytet: ${priorityLabel(changes.priority.from)} → ${priorityLabel(changes.priority.to)}`);
  }
  if (changes.typedObject) details.push(`Pola obiektu: ${changes.typedObject.from || "Brak"} → ${changes.typedObject.to || "Brak"}`);
  if (changes.title) {
    details.push(
      `Tytuł zmieniony z „${changes.title.from}” na „${changes.title.to}”`,
    );
  }
  if (changes.content) {
    details.push(`Treść zmieniona z „${changes.content.from}” na „${changes.content.to}”`);
  }
  if (changes.tags) {
    if (changes.tags.added.length > 0) {
      details.push(...changes.tags.added.map((name) => `Dodano tag: ${name}`));
    }
    if (changes.tags.removed.length > 0) {
      details.push(...changes.tags.removed.map((name) => `Usunięto tag: ${name}`));
    }
  }
  if (changes.workflowTransition) {
    const wt = changes.workflowTransition;
    const statusText = wt.fromStatus ? `${wt.fromStatus} → ${wt.toStatus}` : wt.toStatus;
    const kindPrefix = wt.kind === "reject" ? "Odrzucono" : wt.kind === "approve" ? "Zatwierdzono" : wt.transitionLabel;
    details.push(`Status: ${kindPrefix} (${statusText})${wt.contentVersion ? ` · wersja v${wt.contentVersion}` : ""}`);
    if (wt.reason) {
      details.push(`${wt.kind === "reject" ? "Przyczyna odrzucenia" : "Uzasadnienie"}: ${wt.reason}`);
    }
  }
  return details;
}
