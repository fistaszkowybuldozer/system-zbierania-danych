import { useListAssignableMembers, type DeadlineStatus, type WorkPriority } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CalendarClock, Flag, UserCheck, X } from "lucide-react";
import {
  DEADLINE_BADGE_CLASSES,
  DEADLINE_STATUS_LABELS,
  formatDueAt,
  getBrowserTimeZone,
  getTimeZoneOptions,
  isoToLocalDateTimeInZone,
  localDateTimeInZoneToIso,
  PRIORITY_BADGE_CLASSES,
  PRIORITY_LABELS,
} from "@/lib/work";

export type WorkFieldsValue = {
  assigneeId: string | null;
  dueAt: string | null;
  dueTimezone: string | null;
  priority: WorkPriority | null;
};

const selectClass =
  "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

export function WorkFieldsSection({
  value,
  onChange,
  disabled = false,
  recordId,
  existingAssigneeName,
  existingAssigneeActive = true,
  deadlineStatus,
}: {
  value: WorkFieldsValue;
  onChange: (next: WorkFieldsValue) => void;
  disabled?: boolean;
  recordId?: number;
  existingAssigneeName?: string | null;
  existingAssigneeActive?: boolean;
  deadlineStatus?: DeadlineStatus;
}) {
  const { data: members = [] } = useListAssignableMembers(
    recordId ? { recordId } : undefined,
  );

  const effectiveTimezone = value.dueTimezone || getBrowserTimeZone();
  const timeZoneOptions = getTimeZoneOptions(effectiveTimezone);
  const localInputValue = isoToLocalDateTimeInZone(value.dueAt, effectiveTimezone);

  const hasCurrentAssigneeInList =
    value.assigneeId != null && members.some((m) => m.userId === value.assigneeId);

  const handleDateTimeChange = (rawLocal: string) => {
    if (!rawLocal) {
      onChange({ ...value, dueAt: null, dueTimezone: null });
      return;
    }
    const iso = localDateTimeInZoneToIso(rawLocal, effectiveTimezone);
    if (iso) {
      onChange({ ...value, dueAt: iso, dueTimezone: effectiveTimezone });
    }
  };

  const handleTimezoneChange = (nextTz: string) => {
    if (!value.dueAt) {
      onChange({ ...value, dueTimezone: nextTz });
      return;
    }
    // Keep the same wall-clock date/time when switching timezone, or preserve instant?
    // Preserving the wall-clock time chosen in the input is most intuitive while editing.
    const iso = localInputValue ? localDateTimeInZoneToIso(localInputValue, nextTz) : value.dueAt;
    onChange({ ...value, dueAt: iso ?? value.dueAt, dueTimezone: nextTz });
  };

  const hasAnyWorkField =
    value.assigneeId !== null || value.dueAt !== null || value.priority !== null;

  return (
    <section
      className="space-y-3 rounded-md border bg-muted/20 p-4"
      data-testid="section-work-fields"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UserCheck className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold">Odpowiedzialność, termin i priorytet</h3>
          {deadlineStatus && deadlineStatus !== "none" && (
            <Badge variant="outline" className={DEADLINE_BADGE_CLASSES[deadlineStatus]}>
              {DEADLINE_STATUS_LABELS[deadlineStatus]}
            </Badge>
          )}
        </div>
        {!disabled && hasAnyWorkField && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground"
            onClick={() =>
              onChange({ assigneeId: null, dueAt: null, dueTimezone: null, priority: null })
            }
            data-testid="button-clear-work-fields"
          >
            <X className="mr-1 h-3 w-3" /> Wyczyść wszystko
          </Button>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="work-assignee">Osoba odpowiedzialna</Label>
          <select
            id="work-assignee"
            className={selectClass}
            disabled={disabled}
            value={value.assigneeId ?? ""}
            onChange={(e) =>
              onChange({ ...value, assigneeId: e.target.value || null })
            }
            data-testid="select-work-assignee"
          >
            <option value="">Nieprzypisane</option>
            {value.assigneeId && !hasCurrentAssigneeInList && (
              <option value={value.assigneeId}>
                {existingAssigneeName || value.assigneeId}
                {existingAssigneeActive ? "" : " (usunięty z przestrzeni)"}
              </option>
            )}
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName} ({member.email})
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="work-priority">Priorytet</Label>
          <select
            id="work-priority"
            className={selectClass}
            disabled={disabled}
            value={value.priority ?? ""}
            onChange={(e) =>
              onChange({
                ...value,
                priority: (e.target.value || null) as WorkPriority | null,
              })
            }
            data-testid="select-work-priority"
          >
            <option value="">Brak priorytetu</option>
            <option value="low">Niski</option>
            <option value="normal">Normalny</option>
            <option value="high">Wysoki</option>
            <option value="urgent">Pilny</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="work-due-at">Termin wykonania</Label>
            {!disabled && value.dueAt && (
              <button
                type="button"
                className="text-xs text-muted-foreground hover:text-foreground underline"
                onClick={() => onChange({ ...value, dueAt: null, dueTimezone: null })}
                data-testid="button-clear-due-at"
              >
                Wyczyść termin
              </button>
            )}
          </div>
          <Input
            id="work-due-at"
            type="datetime-local"
            disabled={disabled}
            value={localInputValue}
            onChange={(e) => handleDateTimeChange(e.target.value)}
            data-testid="input-work-due-at"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="work-due-timezone">Strefa czasowa terminu</Label>
          <select
            id="work-due-timezone"
            className={selectClass}
            disabled={disabled || !value.dueAt}
            value={effectiveTimezone}
            onChange={(e) => handleTimezoneChange(e.target.value)}
            data-testid="select-work-timezone"
          >
            {timeZoneOptions.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </div>
      </div>
    </section>
  );
}

export function WorkBadges({
  assigneeName,
  assigneeActive = true,
  priority,
  dueAt,
  dueTimezone,
  deadlineStatus,
}: {
  assigneeName?: string | null;
  assigneeActive?: boolean;
  priority?: WorkPriority | null;
  dueAt?: string | null;
  dueTimezone?: string | null;
  deadlineStatus?: DeadlineStatus;
}) {
  if (!assigneeName && !priority && !dueAt) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {assigneeName && (
        <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
          <UserCheck className="h-3 w-3" />
          {assigneeName}
          {!assigneeActive && " (były członek)"}
        </Badge>
      )}
      {priority && (
        <Badge variant="outline" className={`gap-1 text-[11px] ${PRIORITY_BADGE_CLASSES[priority]}`}>
          <Flag className="h-3 w-3" />
          {PRIORITY_LABELS[priority]}
        </Badge>
      )}
      {dueAt && (
        <Badge
          variant="outline"
          className={`gap-1 text-[11px] ${
            deadlineStatus ? DEADLINE_BADGE_CLASSES[deadlineStatus] : ""
          }`}
          title={formatDueAt(dueAt, dueTimezone)}
        >
          <CalendarClock className="h-3 w-3" />
          {deadlineStatus && deadlineStatus !== "none"
            ? `${DEADLINE_STATUS_LABELS[deadlineStatus]} · ${formatDueAt(dueAt, dueTimezone)}`
            : formatDueAt(dueAt, dueTimezone)}
        </Badge>
      )}
    </div>
  );
}
