import { Feather } from "@expo/vector-icons";
import {
  useListAssignableMembers,
  type DeadlineStatus,
  type WorkPriority,
} from "@workspace/api-client-react";
import React, { useEffect, useMemo, useState } from "react";
import { Text, TextInput, TouchableOpacity, View } from "react-native";

import { useColors } from "@/hooks/useColors";
import {
  browserTimezone,
  formatWorkDeadline,
  isoToWallTime,
  wallTimeToIso,
  WORK_PRIORITY_LABELS,
  WORK_TIMEZONES,
} from "@/lib/work";

export type MobileWorkFields = {
  assigneeId: string | null;
  dueAt: string | null;
  dueTimezone: string | null;
  priority: WorkPriority | null;
};

export function WorkFieldsEditor({
  value,
  onChange,
  disabled = false,
  recordId,
  existingAssigneeName,
  existingAssigneeActive = true,
  deadlineStatus,
}: {
  value: MobileWorkFields;
  onChange: (value: MobileWorkFields) => void;
  disabled?: boolean;
  recordId?: number;
  existingAssigneeName?: string | null;
  existingAssigneeActive?: boolean;
  deadlineStatus?: DeadlineStatus;
}) {
  const colors = useColors();
  const memberQuery = useListAssignableMembers(recordId ? { recordId } : undefined);
  const [memberListOpen, setMemberListOpen] = useState(false);
  const timezone = value.dueTimezone || browserTimezone();
  const zones = useMemo(
    () => [...new Set([timezone, browserTimezone(), ...WORK_TIMEZONES])],
    [timezone],
  );
  const wallTime = isoToWallTime(value.dueAt, timezone);
  const [wallDraft, setWallDraft] = useState(wallTime);
  useEffect(() => setWallDraft(wallTime), [wallTime]);
  const currentAssigneeLabel =
    memberQuery.data?.find((member) => member.userId === value.assigneeId)?.displayName ||
    existingAssigneeName ||
    (value.assigneeId ? "Użytkownik" : "Nieprzypisane");

  const setTimezoneAt = (index: number) => {
    const nextTimezone = zones[(index + zones.length) % zones.length]!;
    const converted = value.dueAt && wallTime
      ? wallTimeToIso(wallTime, nextTimezone)
      : value.dueAt;
    onChange({
      ...value,
      dueAt: converted ?? value.dueAt,
      dueTimezone: value.dueAt ? nextTimezone : value.dueTimezone,
    });
  };

  const updateWallTime = (raw: string) => {
    const cleaned = raw.trim().replace(" ", "T");
    setWallDraft(raw);
    if (!cleaned) {
      onChange({ ...value, dueAt: null, dueTimezone: null });
      return;
    }
    const converted = wallTimeToIso(cleaned, timezone);
    onChange({ ...value, dueAt: converted, dueTimezone: converted ? timezone : value.dueTimezone });
  };

  const inputStyle = {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    color: colors.text,
    backgroundColor: colors.background,
  } as const;
  const buttonStyle = (active: boolean) => ({
    borderWidth: 1,
    borderColor: active ? colors.primary : colors.border,
    backgroundColor: active ? `${colors.primary}18` : colors.card,
    borderRadius: 8,
    minHeight: 40,
    paddingHorizontal: 10,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  });

  return (
    <View style={{ gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.card }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Feather name="check-square" size={17} color={colors.primary} />
        <Text style={{ flex: 1, color: colors.text, fontWeight: "700" }}>Odpowiedzialność i termin</Text>
        {deadlineStatus && deadlineStatus !== "none" && (
          <Text style={{ color: deadlineStatus === "overdue" ? colors.destructive : colors.mutedForeground, fontSize: 12, fontWeight: "600" }}>
            {deadlineStatus === "overdue" ? "Po terminie" : deadlineStatus === "due_soon" ? "Zbliża się" : deadlineStatus === "closed" ? "Zamknięte" : "Zaplanowane"}
          </Text>
        )}
      </View>

      <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Osoba odpowiedzialna</Text>
      {value.assigneeId && !existingAssigneeActive && (
        <Text style={{ color: colors.warning, fontSize: 12 }}>
          {existingAssigneeName || "Były członek przestrzeni"} — zachowana historia przypisania.
        </Text>
      )}
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`Osoba odpowiedzialna: ${currentAssigneeLabel}`}
        accessibilityState={{ expanded: memberListOpen }}
        disabled={disabled}
        onPress={() => setMemberListOpen((open) => !open)}
        style={[inputStyle, { flexDirection: "row", alignItems: "center", justifyContent: "space-between" }]}
        testID="work-assignee-picker"
      >
        <Text style={{ color: colors.text }}>{currentAssigneeLabel}</Text>
        <Feather name={memberListOpen ? "chevron-up" : "chevron-down"} size={17} color={colors.mutedForeground} />
      </TouchableOpacity>
      {memberListOpen && (
        <View style={{ gap: 6 }}>
          <TouchableOpacity
            onPress={() => { onChange({ ...value, assigneeId: null }); setMemberListOpen(false); }}
            style={[buttonStyle(value.assigneeId === null), { alignItems: "flex-start" }]}
            accessibilityRole="radio"
            accessibilityState={{ checked: value.assigneeId === null }}
            testID="work-assignee-none"
          >
            <Text style={{ color: colors.text }}>Nieprzypisane</Text>
          </TouchableOpacity>
          {memberQuery.data?.map((member) => (
            <TouchableOpacity
              key={member.userId}
              onPress={() => { onChange({ ...value, assigneeId: member.userId }); setMemberListOpen(false); }}
              style={[buttonStyle(value.assigneeId === member.userId), { alignItems: "flex-start" }]}
              accessibilityRole="radio"
              accessibilityState={{ checked: value.assigneeId === member.userId }}
              testID={`work-assignee-${member.userId}`}
            >
              <Text style={{ color: colors.text }}>{member.displayName}</Text>
              <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{member.email}</Text>
            </TouchableOpacity>
          ))}
          {memberQuery.isError && <Text style={{ color: colors.destructive, fontSize: 12 }}>Nie udało się pobrać członków przestrzeni.</Text>}
          {!memberQuery.isLoading && !memberQuery.data?.length && (
            <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Brak osób uprawnionych do przypisania.</Text>
          )}
        </View>
      )}

      <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Priorytet</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {(["low", "normal", "high", "urgent"] as const).map((priority) => (
          <TouchableOpacity
            key={priority}
            disabled={disabled}
            onPress={() => onChange({ ...value, priority: value.priority === priority ? null : priority })}
            style={buttonStyle(value.priority === priority)}
            accessibilityRole="button"
            accessibilityState={{ selected: value.priority === priority }}
            testID={`work-priority-${priority}`}
          >
            <Text style={{ color: value.priority === priority ? colors.primary : colors.text, fontSize: 12 }}>
              {WORK_PRIORITY_LABELS[priority]}
            </Text>
          </TouchableOpacity>
        ))}
        {value.priority && (
          <TouchableOpacity disabled={disabled} onPress={() => onChange({ ...value, priority: null })} style={buttonStyle(false)} testID="work-priority-clear">
            <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Wyczyść</Text>
          </TouchableOpacity>
        )}
      </View>

      <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Termin (YYYY-MM-DDTHH:mm)</Text>
      <TextInput
        value={wallDraft}
        onChangeText={updateWallTime}
        editable={!disabled}
        placeholder="2026-12-31T16:00"
        placeholderTextColor={colors.mutedForeground}
        autoCapitalize="none"
        accessibilityLabel="Termin wykonania"
        style={inputStyle}
        testID="work-due-at"
      />
      {!!value.dueAt && (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <Text style={{ color: colors.mutedForeground, fontSize: 12, flex: 1 }} numberOfLines={2}>
              Strefa: {timezone}
            </Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <TouchableOpacity disabled={disabled} onPress={() => setTimezoneAt(zones.indexOf(timezone) - 1)} style={buttonStyle(false)} accessibilityLabel="Poprzednia strefa czasowa">
                <Feather name="chevron-left" size={16} color={colors.text} />
              </TouchableOpacity>
              <TouchableOpacity disabled={disabled} onPress={() => setTimezoneAt(zones.indexOf(timezone) + 1)} style={buttonStyle(false)} accessibilityLabel="Następna strefa czasowa">
                <Feather name="chevron-right" size={16} color={colors.text} />
              </TouchableOpacity>
              <TouchableOpacity disabled={disabled} onPress={() => onChange({ ...value, dueAt: null, dueTimezone: null })} style={buttonStyle(false)} testID="work-clear-due">
                <Text style={{ color: colors.destructive, fontSize: 12 }}>Usuń termin</Text>
              </TouchableOpacity>
            </View>
          </View>
          <Text style={{ color: colors.mutedForeground, fontSize: 11 }}>{formatWorkDeadline(value.dueAt, value.dueTimezone)}</Text>
        </>
      )}
      <TouchableOpacity
        disabled={disabled || (!value.assigneeId && !value.dueAt && !value.priority)}
        onPress={() => onChange({ assigneeId: null, dueAt: null, dueTimezone: null, priority: null })}
        style={{ alignSelf: "flex-start", paddingVertical: 6 }}
        testID="work-clear-all"
      >
        <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>Wyczyść wszystkie pola</Text>
      </TouchableOpacity>
    </View>
  );
}
