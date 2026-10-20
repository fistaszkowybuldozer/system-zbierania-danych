import {
  getGetNotificationPreferencesQueryKey,
  getGetNotificationPushSettingsQueryKey,
  getListNotificationsQueryKey,
  useGetNotificationPreferences,
  useGetNotificationPushSettings,
  useUpdateNotificationPushToken,
  useUpdateNotificationPreferences,
  type NotificationPreferencesUpdate,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Stack, router, useFocusEffect } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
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
  const pushSettings = useGetNotificationPushSettings();
  const updatePreferences = useUpdateNotificationPreferences();
  const updatePushToken = useUpdateNotificationPushToken();
  const [saveError, setSaveError] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [devicePermission, setDevicePermission] = useState<{
    granted: boolean;
    canAskAgain: boolean;
  } | null>(null);

  const refreshPushPermission = useCallback(async () => {
    if (Platform.OS === "web") return;
    const permission = await Notifications.getPermissionsAsync();
    setDevicePermission({
      granted: permission.granted,
      canAskAgain: permission.canAskAgain,
    });
    if (!permission.granted && pushSettings.data?.enabled) {
      await updatePushToken.mutateAsync({ data: { token: null } });
      await queryClient.invalidateQueries({
        queryKey: getGetNotificationPushSettingsQueryKey(),
      });
    }
  }, [pushSettings.data?.enabled, queryClient, updatePushToken]);

  useFocusEffect(
    useCallback(() => {
      void refreshPushPermission().catch(() => {
        setPushError("Nie udało się sprawdzić zgody na urządzeniu.");
      });
    }, [refreshPushPermission]),
  );

  const changePushSetting = async (enabled: boolean) => {
    setPushError(null);
    try {
      if (!enabled) {
        await updatePushToken.mutateAsync({ data: { token: null } });
        await queryClient.invalidateQueries({
          queryKey: getGetNotificationPushSettingsQueryKey(),
        });
        return;
      }
      if (Platform.OS === "web") {
        setPushError("Alerty push są dostępne w aplikacji na iOS i Androidzie.");
        return;
      }

      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("default", {
          name: "Powiadomienia o rekordach",
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      }
      let permission = await Notifications.getPermissionsAsync();
      if (!permission.granted && permission.canAskAgain) {
        permission = await Notifications.requestPermissionsAsync();
      }
      setDevicePermission({
        granted: permission.granted,
        canAskAgain: permission.canAskAgain,
      });
      if (!permission.granted) {
        setPushError(
          permission.canAskAgain
            ? "Nie udzielono zgody na alerty push."
            : "Zezwól na powiadomienia w ustawieniach urządzenia.",
        );
        return;
      }

      const projectId =
        process.env.EXPO_PUBLIC_EAS_PROJECT_ID ??
        Constants.easConfig?.projectId ??
        Constants.expoConfig?.extra?.eas?.projectId;
      if (!projectId) {
        setPushError("Alerty push nie są skonfigurowane dla tej wersji aplikacji.");
        return;
      }
      const token = await Notifications.getExpoPushTokenAsync({ projectId });
      await updatePushToken.mutateAsync({ data: { token: token.data } });
      await queryClient.invalidateQueries({
        queryKey: getGetNotificationPushSettingsQueryKey(),
      });
    } catch {
      setPushError("Nie udało się zmienić ustawienia alertów push.");
    }
  };

  const openDeviceSettings = async () => {
    try {
      await Linking.openSettings();
    } catch {
      setPushError("Nie udało się otworzyć ustawień urządzenia.");
    }
  };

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
      <View
        style={{
          marginTop: 24,
          padding: 16,
          gap: 10,
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderWidth: 1,
          borderRadius: colors.radius,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: colors.text, fontWeight: "600" }}>
              Alerty push
            </Text>
            <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
              Otrzymuj alerty o wybranych zmianach, gdy aplikacja jest zamknięta.
            </Text>
          </View>
          <Switch
            value={!!pushSettings.data?.enabled && devicePermission?.granted !== false}
            onValueChange={(value) => void changePushSetting(value)}
            disabled={
              Platform.OS === "web" ||
              pushSettings.isLoading ||
              pushSettings.isError ||
              updatePushToken.isPending
            }
            trackColor={{ false: colors.border, true: colors.primary }}
            accessibilityLabel="Alerty push"
          />
        </View>
        {pushSettings.isError && (
          <Text style={{ color: colors.destructive, fontSize: 13 }}>
            Nie udało się pobrać ustawienia alertów push.
          </Text>
        )}
        {Platform.OS !== "web" && devicePermission?.granted === false && (
          <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
            Zgoda na powiadomienia jest wyłączona na tym urządzeniu.
          </Text>
        )}
        {devicePermission?.granted === false &&
          devicePermission.canAskAgain === false && (
            <TouchableOpacity
              onPress={() => void openDeviceSettings()}
              accessibilityRole="button"
            >
              <Text style={{ color: colors.primary }}>Otwórz ustawienia urządzenia</Text>
            </TouchableOpacity>
          )}
        {pushError && (
          <Text style={{ color: colors.destructive, fontSize: 13 }}>
            {pushError}
          </Text>
        )}
      </View>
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
