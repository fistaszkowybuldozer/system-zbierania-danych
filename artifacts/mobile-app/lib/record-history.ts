import type { RecordHistoryEntry } from "@workspace/api-client-react";
import { WORK_PRIORITY_LABELS } from "@/lib/work";

export function historyActorName(entry: RecordHistoryEntry): string {
  const fullName = [entry.userFirstName, entry.userLastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  return fullName || entry.userEmail || "Automat systemowy";
}

export function historyActionLabel(entry: RecordHistoryEntry): string {
  switch (entry.action) {
    case "created":
      return "Utworzono";
    case "updated":
      return "Zaktualizowano";
    case "deleted":
      return "Usunięto";
    default:
      return "Zmieniono";
  }
}

function shorten(value: string, maxLength = 56): string {
  const trimmed = value.trim();
  return trimmed.length > maxLength
    ? `${trimmed.slice(0, maxLength)}…`
    : trimmed;
}

export function historyChangeDetails(entry: RecordHistoryEntry): string[] {
  const changes = entry.changes;
  if (!changes) return [];

  const details: string[] = [];
  if (changes.title) {
    details.push(
      `Tytuł: „${shorten(changes.title.from)}” → „${shorten(changes.title.to)}”`,
    );
  }
  if (changes.content) details.push("Zmieniono treść");
  if (changes.location) details.push(`Lokalizacja: „${changes.location.from || "Nie podano"}” → „${changes.location.to || "Nie podano"}”`);
  if (changes.assignee) details.push(`Odpowiedzialny: ${changes.assignee.from || "Nieprzypisane"} → ${changes.assignee.to || "Nieprzypisane"}`);
  if (changes.dueAt) {
    const showDue = (value: string | null) => {
      if (!value) return "Bez terminu";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return "Termin nieznany";
      try {
        const zone = changes.dueAt?.timezone || "UTC";
        return `${new Intl.DateTimeFormat("pl-PL", { timeZone: zone, dateStyle: "short", timeStyle: "short" }).format(date)} (${zone})`;
      } catch {
        return date.toLocaleString("pl-PL");
      }
    };
    details.push(`Termin: ${showDue(changes.dueAt.from)} → ${showDue(changes.dueAt.to)}`);
  }
  if (changes.priority) {
    const label = (value: string | null) =>
      value && value in WORK_PRIORITY_LABELS
        ? WORK_PRIORITY_LABELS[value as keyof typeof WORK_PRIORITY_LABELS]
        : "Brak";
    details.push(`Priorytet: ${label(changes.priority.from)} → ${label(changes.priority.to)}`);
  }
  if (changes.typedObject) details.push(`Pola obiektu: ${changes.typedObject.from || "Brak"} → ${changes.typedObject.to || "Brak"}`);
  if (changes.tags?.added.length) {
    details.push(`Dodano tagi: ${changes.tags.added.join(", ")}`);
  }
  if (changes.tags?.removed.length) {
    details.push(`Usunięto tagi: ${changes.tags.removed.join(", ")}`);
  }
  if (changes.workflowTransition) {
    const wt = changes.workflowTransition;
    const statusText = wt.fromStatus ? `${wt.fromStatus} → ${wt.toStatus}` : wt.toStatus;
    const kindPrefix = wt.kind === "reject" ? "Odrzucono" : wt.kind === "approve" ? "Zatwierdzono" : wt.transitionLabel;
    details.push(`Status: ${kindPrefix} (${statusText})${wt.contentVersion ? ` · v${wt.contentVersion}` : ""}`);
    if (wt.reason) {
      details.push(`${wt.kind === "reject" ? "Przyczyna odrzucenia" : "Uzasadnienie"}: ${wt.reason}`);
    }
  }
  return details;
}

export function formatHistoryDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("pl-PL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}