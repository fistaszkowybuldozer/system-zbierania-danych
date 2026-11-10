import React from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { useColors } from "@/hooks/useColors";

export function RecordLocationInput({ value, onChange, disabled = false, testID }: {
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
  testID: string;
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.text }]}>Lokalizacja dokumentu (opcjonalnie)</Text>
      <TextInput
        testID={testID}
        accessibilityLabel="Lokalizacja dokumentu"
        value={value}
        onChangeText={onChange}
        editable={!disabled}
        maxLength={1000}
        multiline
        textAlignVertical="top"
        placeholder="Np. archiwum, półka 2, teczka A lub folder na USB"
        placeholderTextColor={colors.mutedForeground}
        style={[styles.input, { color: colors.text, backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius }]}
      />
      <Text style={[styles.help, { color: colors.mutedForeground }]}>
        Maks. 1000 znaków. Pusty opis usuwa lokalizację. Nie otwiera plików.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 8 },
  label: { fontSize: 14, fontWeight: "600" },
  input: { borderWidth: 1, padding: 12, fontSize: 16, minHeight: 72 },
  help: { fontSize: 12, lineHeight: 18 },
});
