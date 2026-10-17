import {
  getGetNotificationPreferencesQueryKey,
  getListNotificationsQueryKey,
  useGetNotificationPreferences,
  useUpdateNotificationPreferences,
  type NotificationPreferencesUpdate,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Stack, router } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";

const preferenceOptions: {
  key: keyof NotificationPreferencesUpdate;
  title: string;
  description: string;
}[] = [
  {
    key: "created",
    title: "Nowy rekord",
    description: "Gdy ktoś utworzy rekord.",
  },
  {
    key: "updated",
    title: "Zmiana rekordu",
    description: "Gdy ktoś edytuje rekord.",
  },
  {
    key: "deleted",
    title: "Usunięty rekord",
    description: "Gdy ktoś usunie rekord.",
  },
];

export default function NotificationSettingsScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const {
    data: preferences,
    isLoading,
    isError,
    refetch,
  } = useGetNotificationPreferences();
  const updatePreferences = useUpdateNotificationPreferences();
  const [saveError, setSaveError] = useState(false);

  const changePreference = async (
    key: keyof NotificationPreferencesUpdate,
    value: boolean,
  ) => {
    setSaveError(false);
    try {
      await updatePreferences.mutateAsync({ data: { [key]: value } });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: getGetNotificationPreferencesQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getListNotificationsQueryKey(),
        }),
      ]);
    } catch {
      setSaveError(true);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: 20 }}>
      <Stack.Screen options={{ title: "Preferencje powiadomień" }} />
      <Text style={{ color: colors.text, fontSize: 15, lineHeight: 22 }}>
        Wybierz, które zmiany w rekordach mają pojawiać się w Twojej aktywności.
        Twoje własne zmiany nie są pokazywane.
      </Text>

      {isLoading ? (
        <View style={{ padding: 28, alignItems: "center" }}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : isError || !preferences ? (
        <View style={{ paddingVertical: 20, gap: 12 }}>
          <Text style={{ color: colors.destructive }}>
            Nie udało się pobrać zapisanych ustawień.
          </Text>
          <TouchableOpacity
            onPress={() => void refetch()}
            accessibilityRole="button"
            testID="retry-notification-preferences"
          >
            <Text style={{ color: colors.primary }}>Spróbuj ponownie</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View
          style={{
            marginTop: 20,
            backgroundColor: colors.card,
            borderColor: colors.border,
            borderWidth: 1,
            borderRadius: colors.radius,
          }}
        >
          {preferenceOptions.map((option, index) => (
            <View
              key={option.key}
              style={{
                minHeight: 76,
                paddingHorizontal: 16,
                paddingVertical: 12,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
                borderBottomWidth: index === preferenceOptions.length - 1 ? 0 : 1,
                borderBottomColor: colors.border,
              }}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ color: colors.text, fontWeight: "600" }}>
                  {option.title}
                </Text>
                <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
                  {option.description}
                </Text>
              </View>
              <Switch
                value={preferences[option.key] ?? false}
                onValueChange={(value) => void changePreference(option.key, value)}
                disabled={updatePreferences.isPending}
                trackColor={{ false: colors.border, true: colors.primary }}
                accessibilityLabel={option.title}
              />
            </View>
          ))}
        </View>
      )}

      {updatePreferences.isPending && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 16 }}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
            Zapisywanie ustawienia…
          </Text>
        </View>
      )}
      {saveError && (
        <Text style={{ color: colors.destructive, marginTop: 16 }}>
          Nie udało się zapisać ustawienia. Spróbuj ponownie.
        </Text>
      )}
      <TouchableOpacity
        onPress={() => router.replace("/activity")}
        style={{ marginTop: 24, alignSelf: "flex-start" }}
        accessibilityRole="button"
      >
        <Text style={{ color: colors.primary }}>Wróć do aktywności</Text>
      </TouchableOpacity>
    </View>
  );
}
