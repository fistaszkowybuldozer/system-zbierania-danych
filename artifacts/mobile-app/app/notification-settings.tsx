import {
  getGetNotificationPreferencesQueryKey,
  getGetNotificationPushSettingsQueryKey,
  getListNotificationsQueryKey,
  useGetNotificationPreferences,
  useGetNotificationPushSettings,
  useListTags,
  useUpdateNotificationPushToken,
  useUpdateNotificationPreferences,
  type Tag,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { Stack, router, useFocusEffect } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  ScrollView,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

import { useColors } from "@/hooks/useColors";
import {
  getCurrentExpoPushToken,
  getExpoProjectId,
  saveExpoPushToken,
} from "@/lib/push-device";

const preferenceOptions: {
  key: "created" | "updated" | "deleted" | "assigned" | "dueSoon" | "overdue";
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
  {
    key: "assigned",
    title: "Przypisane zadanie",
    description: "Gdy przypisano Ci sprawę lub rekord.",
  },
  {
    key: "dueSoon",
    title: "Zbliżający się termin",
    description: "Gdy termin Twojego zadania jest blisko.",
  },
  {
    key: "overdue",
    title: "Zaległe zadanie",
    description: "Gdy przypisane zadanie przekroczy termin.",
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
  const tagsQuery = useListTags();
  const [deviceToken, setDeviceToken] = useState<string | null>(null);
  const pushSettings = useGetNotificationPushSettings(
    { token: deviceToken ?? "ExpoPushToken[unavailable]" },
    {
      query: {
        enabled: !!deviceToken,
        queryKey: getGetNotificationPushSettingsQueryKey({
          token: deviceToken ?? "ExpoPushToken[unavailable]",
        }),
      },
    },
  );
  const updatePreferences = useUpdateNotificationPreferences();
  const updatePushToken = useUpdateNotificationPushToken();
  const [saveError, setSaveError] = useState(false);
  const [leadHoursDraft, setLeadHoursDraft] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [devicePermission, setDevicePermission] = useState<{
    granted: boolean;
    canAskAgain: boolean;
  } | null>(null);

  const refreshPushPermission = useCallback(async () => {
    if (Platform.OS === "web") return;
    const permission = await Notifications.getPermissionsAsync();
    const token = await getCurrentExpoPushToken(getExpoProjectId());
    setDeviceToken(token);
    setDevicePermission({
      granted: permission.granted,
      canAskAgain: permission.canAskAgain,
    });
    if (!permission.granted && token) {
      await updatePushToken.mutateAsync({
        data: { token, enabled: false },
      });
      await queryClient.invalidateQueries({
        queryKey: getGetNotificationPushSettingsQueryKey({ token }),
      });
      await saveExpoPushToken(null);
      setDeviceToken(null);
    }
  }, [queryClient, updatePushToken]);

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
        if (!deviceToken) {
          setPushError("Nie udało się ustalić tokenu tego urządzenia.");
          return;
        }
        await updatePushToken.mutateAsync({
          data: { token: deviceToken, enabled: false },
        });
        await queryClient.invalidateQueries({
          queryKey: getGetNotificationPushSettingsQueryKey({
            token: deviceToken,
          }),
        });
        await saveExpoPushToken(null);
        setDeviceToken(null);
        return;
      }
      if (Platform.OS === "web") {
        setPushError(
          "Alerty push są dostępne w aplikacji na iOS i Androidzie.",
        );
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

      const projectId = getExpoProjectId();
      if (!projectId) {
        setPushError(
          "Alerty push nie są skonfigurowane dla tej wersji aplikacji.",
        );
        return;
      }
      const token = await Notifications.getExpoPushTokenAsync({ projectId });
      await saveExpoPushToken(token.data);
      setDeviceToken(token.data);
      await updatePushToken.mutateAsync({
        data: { token: token.data, enabled: true },
      });
      await queryClient.invalidateQueries({
        queryKey: getGetNotificationPushSettingsQueryKey({
          token: token.data,
        }),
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
    key: "created" | "updated" | "deleted" | "assigned" | "dueSoon" | "overdue",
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

  const saveLeadHours = async () => {
    if (leadHoursDraft === null) return;
    const value = Number(leadHoursDraft);
    if (!Number.isInteger(value) || value < 1 || value > 168) {
      setSaveError(true);
      return;
    }
    setSaveError(false);
    try {
      await updatePreferences.mutateAsync({ data: { reminderLeadHours: value } });
      setLeadHoursDraft(null);
      await queryClient.invalidateQueries({ queryKey: getGetNotificationPreferencesQueryKey() });
    } catch {
      setSaveError(true);
    }
  };

  const changeTag = async (tag: Tag, checked: boolean) => {
    if (!preferences) return;
    const selectedTagIds = new Set(preferences.tagIds);
    if (checked) selectedTagIds.add(tag.id);
    else selectedTagIds.delete(tag.id);
    setSaveError(false);
    try {
      await updatePreferences.mutateAsync({
        data: { tagIds: [...selectedTagIds].sort((a, b) => a - b) },
      });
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
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ flexGrow: 1, padding: 20 }}
    >
      <Stack.Screen options={{ title: "Preferencje powiadomień" }} />
      <Text style={{ color: colors.text, fontSize: 15, lineHeight: 22 }}>
        Wybierz, które zmiany i przypomnienia o zadaniach mają pojawiać się w Twojej aktywności.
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
                borderBottomWidth:
                  index === preferenceOptions.length - 1 ? 0 : 1,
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
                onValueChange={(value) =>
                  void changePreference(option.key, value)
                }
                disabled={updatePreferences.isPending}
                trackColor={{ false: colors.border, true: colors.primary }}
                accessibilityLabel={option.title}
              />
            </View>
          ))}
        </View>
      )}

      <View style={{ marginTop: 24, gap: 10 }}>
        <View style={{ gap: 4 }}>
          <Text style={{ color: colors.text, fontSize: 16, fontWeight: "600" }}>
            Tagi
          </Text>
          <Text
            style={{
              color: colors.mutedForeground,
              fontSize: 13,
              lineHeight: 19,
            }}
          >
            Bez wybranych tagów zobaczysz zmiany ze wszystkich obszarów.
          </Text>
        </View>
        <View
          style={{
            backgroundColor: colors.card,
            borderColor: colors.border,
            borderWidth: 1,
            borderRadius: colors.radius,
          }}
        >
          {tagsQuery.isLoading ? (
            <View style={{ padding: 24, alignItems: "center" }}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : tagsQuery.isError ? (
            <View style={{ padding: 16, gap: 10 }}>
              <Text style={{ color: colors.destructive }}>
                Nie udało się pobrać tagów.
              </Text>
              <TouchableOpacity
                onPress={() => void tagsQuery.refetch()}
                accessibilityRole="button"
                testID="retry-notification-tags"
              >
                <Text style={{ color: colors.primary }}>Spróbuj ponownie</Text>
              </TouchableOpacity>
            </View>
          ) : tagsQuery.data?.length ? (
            tagsQuery.data.map((tag, index) => (
              <View
                key={tag.id}
                style={{
                  minHeight: 56,
                  paddingHorizontal: 16,
                  paddingVertical: 10,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 16,
                  borderBottomWidth:
                    index === tagsQuery.data.length - 1 ? 0 : 1,
                  borderBottomColor: colors.border,
                }}
              >
                <Text
                  style={{ flex: 1, color: colors.text, fontWeight: "500" }}
                >
                  {tag.name}
                </Text>
                <Switch
                  value={preferences?.tagIds.includes(tag.id) ?? false}
                  onValueChange={(value) => void changeTag(tag, value)}
                  disabled={!preferences || updatePreferences.isPending}
                  trackColor={{ false: colors.border, true: colors.primary }}
                  accessibilityLabel={`Powiadomienia dla tagu ${tag.name}`}
                />
              </View>
            ))
          ) : (
            <Text
              style={{
                padding: 16,
                color: colors.mutedForeground,
                fontSize: 13,
              }}
            >
              Nie ma jeszcze żadnych tagów.
            </Text>
          )}
        </View>
      </View>

      {updatePreferences.isPending && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            marginTop: 16,
          }}
        >
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
            Zapisywanie ustawienia…
          </Text>
        </View>
      )}
      {preferences && (
        <View style={{ marginTop: 20, padding: 16, gap: 8, backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderRadius: colors.radius }}>
          <Text style={{ color: colors.text, fontWeight: "600" }}>Przypomnij przed terminem</Text>
          <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>Ustaw liczbę godzin przed terminem (od 1 do 168).</Text>
          <TextInput
            value={leadHoursDraft ?? String(preferences.reminderLeadHours)}
            onChangeText={setLeadHoursDraft}
            onBlur={() => void saveLeadHours()}
            keyboardType="number-pad"
            editable={!updatePreferences.isPending}
            accessibilityLabel="Liczba godzin przed terminem"
            testID="reminder-lead-hours"
            style={{ minHeight: 44, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 8, color: colors.text, backgroundColor: colors.background }}
          />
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
              Otrzymuj alerty o wybranych zmianach, gdy aplikacja jest
              zamknięta.
            </Text>
          </View>
          <Switch
            value={
              !!pushSettings.data?.enabled &&
              devicePermission?.granted !== false
            }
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
        {Platform.OS !== "web" && !deviceToken && !pushSettings.isLoading && (
          <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
            Nie można sprawdzić alertów na tym urządzeniu.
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
              <Text style={{ color: colors.primary }}>
                Otwórz ustawienia urządzenia
              </Text>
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
    </ScrollView>
  );
}
