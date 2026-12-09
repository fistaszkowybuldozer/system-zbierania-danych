import type { DeadlineStatus, WorkPriority } from "@workspace/api-client-react";

export const COMMON_TIMEZONES = [
  "Europe/Warsaw",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Asia/Tokyo",
];

export function getBrowserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || "Europe/Warsaw";
  } catch {
    return "Europe/Warsaw";
  }
}

export function getTimeZoneOptions(current?: string | null): string[] {
  const browser = getBrowserTimeZone();
  const set = new Set<string>([browser, ...COMMON_TIMEZONES]);
  if (current) set.add(current);
  return [...set];
}

export const PRIORITY_LABELS: Record<WorkPriority, string> = {
  low: "Niski",
  normal: "Normalny",
  high: "Wysoki",
  urgent: "Pilny",
};

export const PRIORITY_BADGE_CLASSES: Record<WorkPriority, string> = {
  low: "border-slate-300 bg-slate-100 text-slate-700",
  normal: "border-blue-300 bg-blue-50 text-blue-700",
  high: "border-amber-400 bg-amber-50 text-amber-800",
  urgent: "border-red-400 bg-red-50 text-red-700",
};

export const DEADLINE_STATUS_LABELS: Record<DeadlineStatus, string> = {
  overdue: "Opóźnione",
  due_soon: "Zbliża się termin",
  upcoming: "Zaplanowane",
  none: "Bez terminu",
  closed: "Zamknięte",
};

export const DEADLINE_BADGE_CLASSES: Record<DeadlineStatus, string> = {
  overdue: "border-red-400 bg-red-50 text-red-700",
  due_soon: "border-amber-400 bg-amber-50 text-amber-800",
  upcoming: "border-emerald-300 bg-emerald-50 text-emerald-700",
  none: "border-muted bg-muted/50 text-muted-foreground",
  closed: "border-slate-300 bg-slate-100 text-slate-600",
};

function getDatePartsInZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/**
 * Convert an ISO timestamp to a `YYYY-MM-DDTHH:mm` string representing wall-clock time
 * in the target IANA timezone (suitable for `<input type="datetime-local">`).
 */
export function isoToLocalDateTimeInZone(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const p = getDatePartsInZone(date, timeZone);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
  } catch {
    return "";
  }
}

/**
 * Convert a wall-clock `YYYY-MM-DDTHH:mm` string in an IANA timezone to an ISO-8601 UTC string.
 */
export function localDateTimeInZoneToIso(localValue: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localValue.trim());
  if (!match) return null;
  const [, y, m, d, hh, mm] = match.map(Number);
  const targetUtcMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  const dateCheck = new Date(targetUtcMs);
  if (
    dateCheck.getUTCFullYear() !== y ||
    dateCheck.getUTCMonth() + 1 !== m ||
    dateCheck.getUTCDate() !== d ||
    hh > 23 ||
    mm > 59
  ) {
    return null;
  }

  try {
    // Two-pass offset refinement handles DST transitions accurately.
    let guess = targetUtcMs;
    for (let i = 0; i < 2; i++) {
      const actual = getDatePartsInZone(new Date(guess), timeZone);
      const actualAsUtcMs = Date.UTC(
        actual.year,
        actual.month - 1,
        actual.day,
        actual.hour,
        actual.minute,
        actual.second,
        0,
      );
      const diff = targetUtcMs - actualAsUtcMs;
      if (diff === 0) break;
      guess += diff;
    }
    return new Date(guess).toISOString();
  } catch {
    return null;
  }
}

export function formatDueAt(dueAt: string | null | undefined, dueTimezone?: string | null): string {
  if (!dueAt) return "Brak terminu";
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return "Brak terminu";
  const tz = dueTimezone || getBrowserTimeZone();
  try {
    const formatted = new Intl.DateTimeFormat("pl-PL", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
    return `${formatted} (${tz})`;
  } catch {
    return date.toLocaleString("pl-PL");
  }
}
