import React from "react";
import { View } from "react-native";
import { useColors } from "@/hooks/useColors";

export type FormDatePickerProps = { value: string; kind: "date" | "datetime"; onChange: (value: string) => void; disabled?: boolean; label: string };
// Metro selects the .native implementation on phones.
export function FormDatePicker({ value, kind, onChange, disabled, label }: FormDatePickerProps) {
  const colors = useColors();
  const display = kind === "date" ? value : value ? localDateTime(new Date(value)) : "";
  return <View>{React.createElement("input", {
    type: kind === "date" ? "date" : "datetime-local", value: display, disabled,
    "aria-label": label,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      onChange(!next || kind === "date" ? next : new Date(next).toISOString());
    },
    style: { padding: 12, fontSize: 16, color: colors.text, background: colors.card, border: `1px solid ${colors.border}` },
  })}</View>;
}
function localDateTime(d: Date) {
  if (!Number.isFinite(d.getTime())) return "";
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
