import type { DeadlineStatus, WorkPriority } from "@workspace/api-client-react";

export const WORK_TIMEZONES = [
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

export const WORK_PRIORITY_LABELS: Record<WorkPriority, string> = {
  low: "Niski",
  normal: "Normalny",
  high: "Wysoki",
  urgent: "Pilny",
};

export const WORK_DEADLINE_LABELS: Record<DeadlineStatus, string> = {
  overdue: "Po terminie",
  due_soon: "Zbliża się termin",
  upcoming: "Zaplanowane",
  none: "Bez terminu",
  closed: "Zamknięte",
};

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Warsaw";
  } catch {
    return "Europe/Warsaw";
  }
}

function partsInZone(date: Date, timeZone: string) {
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
  const get = (key: string) => Number(parts.find((p) => p.type === key)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

export function isoToWallTime(iso: string | null | undefined, timezone: string): string {
  if (!iso) return "";
  try {
    const p = partsInZone(new Date(iso), timezone);
    const pad = (v: number) => String(v).padStart(2, "0");
    return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
  } catch {
    return "";
  }
}

export function wallTimeToIso(value: string, timezone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  try {
    for (let i = 0; i < 3; i++) {
      const p = partsInZone(new Date(guess), timezone);
      const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      const diff = target - represented;
      if (!diff) break;
      guess += diff;
    }
    return new Date(guess).toISOString();
  } catch {
    return null;
  }
}

export function formatWorkDeadline(value?: string | null, timezone?: string | null): string {
  if (!value) return "Bez terminu";
  try {
    const zone = timezone || browserTimezone();
    return `${new Intl.DateTimeFormat("pl-PL", {
      timeZone: zone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(value))} (${zone})`;
  } catch {
    return new Date(value).toLocaleString("pl-PL");
  }
}
