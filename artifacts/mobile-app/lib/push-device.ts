import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

const EXPO_PUSH_TOKEN_KEY = "push-alerts:expo-token";

export function getExpoProjectId(): string | null {
  return (
    process.env.EXPO_PUBLIC_EAS_PROJECT_ID ??
    Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.eas?.projectId ??
    null
  );
}

export async function getStoredExpoPushToken(): Promise<string | null> {
  return AsyncStorage.getItem(EXPO_PUSH_TOKEN_KEY);
}

export async function saveExpoPushToken(token: string | null): Promise<void> {
  if (token) {
    await AsyncStorage.setItem(EXPO_PUSH_TOKEN_KEY, token);
  } else {
    await AsyncStorage.removeItem(EXPO_PUSH_TOKEN_KEY);
  }
}

export async function getCurrentExpoPushToken(
  projectId: string | null,
): Promise<string | null> {
  const storedToken = await getStoredExpoPushToken();
  if (!projectId) return storedToken;

  try {
    const result = await Notifications.getExpoPushTokenAsync({ projectId });
    await saveExpoPushToken(result.data);
    return result.data;
  } catch {
    return storedToken;
  }
}
