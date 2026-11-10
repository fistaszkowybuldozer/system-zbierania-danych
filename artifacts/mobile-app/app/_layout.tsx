import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { ClerkLoaded, ClerkProvider, useAuth } from "@clerk/expo";
import { resourceCache } from "@clerk/expo/resource-cache";
import * as SecureStore from "expo-secure-store";
import * as Notifications from "expo-notifications";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { useQueryClient } from "@tanstack/react-query";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { OfflineRecordsProvider } from "@/lib/OfflineRecordsProvider";
import { WorkspaceProvider } from "@/lib/WorkspaceProvider";
import { setAuthTokenGetter, setBaseUrl } from "@workspace/api-client-react";

setBaseUrl(`https://${process.env.EXPO_PUBLIC_DOMAIN}`);

if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

const tokenCache = {
  async getToken(key: string) {
    return SecureStore.getItemAsync(key);
  },
  async saveToken(key: string, value: string) {
    return SecureStore.setItemAsync(key, value);
  },
  async clearToken(key: string) {
    return SecureStore.deleteItemAsync(key);
  },
};

function TokenSync() {
  const { getToken } = useAuth();
  useEffect(() => {
    setAuthTokenGetter(() => getToken());
  }, [getToken]);
  return null;
}

function RootLayoutNav() {
  const { isSignedIn, isLoaded, userId } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const authCacheScope = `${isSignedIn ? "signed-in" : "signed-out"}:${userId ?? ""}`;
  const [cacheReadyForScope, setCacheReadyForScope] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!isLoaded) return;
    // WorkspaceProvider clears account/workspace-scoped queries before mounting
    // screens. Clearing here would also remove the membership query and loop.
    setCacheReadyForScope(authCacheScope);
  }, [authCacheScope, isLoaded, queryClient]);

  useEffect(() => {
    if (Platform.OS === "web" || !isSignedIn) return;
    let active = true;
    const openActivity = () => {
      if (active) router.push("/activity");
    };
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (
        response?.notification.request.content.data.screen === "activity"
      ) {
        openActivity();
        void Notifications.clearLastNotificationResponseAsync();
      }
    });
    const subscription =
      Notifications.addNotificationResponseReceivedListener(openActivity);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [isSignedIn, router]);

  if (!isLoaded || cacheReadyForScope !== authCacheScope) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <>
      <TokenSync />
      <Stack screenOptions={{ headerBackTitle: "Wróć" }}>
        <Stack.Protected guard={!isSignedIn}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!!isSignedIn}>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="activity" options={{ title: "Aktywność" }} />
            <Stack.Screen name="cases/index" options={{ title: "Sprawy" }} />
            <Stack.Screen name="cases/[id]" options={{ title: "Sprawa" }} />
            <Stack.Screen
              name="notification-settings"
              options={{ title: "Preferencje powiadomień" }}
            />
            <Stack.Screen
              name="records/[id]"
              options={{ title: "Szczegóły rekordu" }}
            />
            <Stack.Screen
              name="verify"
              options={{ title: "Weryfikuj skan", presentation: "modal" }}
            />
        </Stack.Protected>
      </Stack>
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <ClerkProvider
      publishableKey={process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!}
      tokenCache={tokenCache}
      __experimental_resourceCache={Platform.OS === "web" ? undefined : resourceCache}
    >
      <ClerkLoaded>
        <SafeAreaProvider>
          <ErrorBoundary>
            <QueryClientProvider client={queryClient}>
              <GestureHandlerRootView>
                <KeyboardProvider>
                  <TokenSync />
                  <WorkspaceProvider>
                    <OfflineRecordsProvider>
                      <RootLayoutNav />
                    </OfflineRecordsProvider>
                  </WorkspaceProvider>
                </KeyboardProvider>
              </GestureHandlerRootView>
            </QueryClientProvider>
          </ErrorBoundary>
        </SafeAreaProvider>
      </ClerkLoaded>
    </ClerkProvider>
  );
}
