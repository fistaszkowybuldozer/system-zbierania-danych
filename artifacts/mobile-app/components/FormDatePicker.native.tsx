import React, { useState } from "react";
import { Platform, Text, TouchableOpacity, View } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { useColors } from "@/hooks/useColors";
import type { FormDatePickerProps } from "./FormDatePicker";

export function FormDatePicker({ value, kind, onChange, disabled, label }: FormDatePickerProps) {
  const colors = useColors();
  const [mode, setMode] = useState<"date" | "time" | null>(null);
  let date = value ? new Date(kind === "date" ? `${value}T12:00:00` : value) : new Date();
  if (!Number.isFinite(date.getTime())) date = new Date();
  return <View style={{ gap: 8 }}>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={() => setMode("date")}>
      <Text style={{ color: colors.primary, paddingVertical: 12 }}>{value ? kind === "date" ? value : date.toLocaleString() : "Wybierz datę"}</Text>
    </TouchableOpacity>
    {kind === "datetime" && <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={() => setMode("time")}>
      <Text style={{ color: colors.primary, paddingVertical: 12 }}>Wybierz godzinę</Text>
    </TouchableOpacity>}
    {!!value && <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={() => onChange("")}><Text style={{ color: colors.primary }}>Wyczyść</Text></TouchableOpacity>}
    {mode && <DateTimePicker value={date} mode={mode} display={Platform.OS === "ios" ? "inline" : "default"} onChange={(event, selected) => {
      if (Platform.OS !== "ios" || event.type === "dismissed") setMode(null);
      if (event.type === "dismissed" || !selected) return;
      onChange(kind === "date" ? `${selected.getFullYear()}-${String(selected.getMonth() + 1).padStart(2, "0")}-${String(selected.getDate()).padStart(2, "0")}` : selected.toISOString());
    }} />}
    {mode && Platform.OS === "ios" && <TouchableOpacity onPress={() => setMode(null)} accessibilityRole="button"><Text style={{ color: colors.primary }}>Gotowe</Text></TouchableOpacity>}
    {kind === "datetime" && <Text style={{ color: colors.mutedForeground }}>Strefa: {Intl.DateTimeFormat().resolvedOptions().timeZone}. Zapis UTC.</Text>}
  </View>;
}
