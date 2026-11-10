import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

// Fast wiring guard only. This deliberately mocks native modules; it cannot
// establish that Clerk's experimental resource cache survives a device restart.
const source = fs.readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
}).outputText;

function layout(platform) {
  const values = new Map();
  const resourceCache = {};
  const ClerkProvider = Symbol("ClerkProvider");
  const OfflineRecordsProvider = Symbol("OfflineRecordsProvider");
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (value) => [value, () => {}],
    useEffect: () => {},
  };
  const modules = {
    "@expo-google-fonts/inter": { useFonts: () => [true, null] },
    "@clerk/expo": { ClerkProvider, ClerkLoaded: Symbol("ClerkLoaded") },
    "@clerk/expo/resource-cache": { resourceCache },
    "expo-secure-store": {
      getItemAsync: async (key) => values.get(key) ?? null,
      setItemAsync: async (key, value) => { values.set(key, value); },
      deleteItemAsync: async (key) => { values.delete(key); },
    },
    "@tanstack/react-query": { QueryClient: class {}, QueryClientProvider: Symbol() },
    "expo-router": { useRouter: () => ({ push() {} }) },
    "expo-notifications": {
      setNotificationHandler() {},
      getLastNotificationResponseAsync: async () => null,
      clearLastNotificationResponseAsync: async () => {},
      addNotificationResponseReceivedListener: () => ({ remove() {} }),
    },
    "expo-splash-screen": { preventAutoHideAsync() {} },
    react,
    "react-native": { Platform: { OS: platform } },
    "react-native-gesture-handler": { GestureHandlerRootView: Symbol() },
    "react-native-keyboard-controller": { KeyboardProvider: Symbol() },
    "react-native-safe-area-context": { SafeAreaProvider: Symbol() },
    "@/components/ErrorBoundary": { ErrorBoundary: Symbol() },
    "@/lib/OfflineRecordsProvider": { OfflineRecordsProvider },
    "@/lib/WorkspaceProvider": { WorkspaceProvider: Symbol("WorkspaceProvider") },
    "@workspace/api-client-react": { setBaseUrl() {} },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    process: { env: { EXPO_PUBLIC_DOMAIN: "example.invalid", EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "test" } },
    require(name) {
      assert.ok(Object.hasOwn(modules, name), `Unexpected layout dependency: ${name}`);
      return modules[name];
    },
  });
  return {
    root: module.exports.default(), resourceCache, ClerkProvider, OfflineRecordsProvider,
  };
}

for (const platform of ["ios", "android", "web"]) {
  test(`${platform}: root retains account queue inside Clerk and correct resource-cache boundary`, async () => {
    const { root, resourceCache, ClerkProvider, OfflineRecordsProvider } = layout(platform);
    assert.equal(root.type, ClerkProvider);
    assert.equal(root.props.__experimental_resourceCache, platform === "web" ? undefined : resourceCache);
    const descendants = (node) => node && typeof node === "object"
      ? [node, ...node.children.flatMap(descendants)] : [];
    assert.equal(descendants(root).filter((node) => node.type === OfflineRecordsProvider).length, 1);
    // Verify the token-cache contract alongside (not instead of) resource cache.
    const cache = root.props.tokenCache;
    assert.equal(await cache.getToken("session"), null);
    await cache.saveToken("session", "synthetic-token");
    assert.equal(await cache.getToken("session"), "synthetic-token");
    await cache.clearToken("session");
    assert.equal(await cache.getToken("session"), null);
  });
}
