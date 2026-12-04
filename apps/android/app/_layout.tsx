import * as QuickActions from "expo-quick-actions";
import { Stack } from "expo-router";
import { ShareIntentProvider } from "expo-share-intent";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppProvider } from "../src/state/app";
import { colors } from "../src/theme";

export default function RootLayout() {
  useEffect(() => {
    // Launcher long-press shortcuts; icons are drawables written by plugins/withQuickSettingsTile.js.
    void QuickActions.setItems([
      { id: "voice", title: "Голосовая заметка", icon: "ic_cortex_mic", params: { href: "/capture?mode=voice" } },
      { id: "text", title: "Быстрая заметка", icon: "ic_cortex_text", params: { href: "/capture?mode=text" } },
    ]);
  }, []);

  return (
    <ShareIntentProvider>
      <AppProvider>
        <SafeAreaProvider>
          <StatusBar style="light" />
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: colors.bg },
              headerTintColor: colors.text,
              headerShadowVisible: false,
              contentStyle: { backgroundColor: colors.bg },
              animation: "fade",
            }}
          >
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="login" options={{ headerShown: false }} />
            <Stack.Screen name="capture" options={{ headerShown: false }} />
            <Stack.Screen name="note/[id]" options={{ title: "Заметка" }} />
          </Stack>
        </SafeAreaProvider>
      </AppProvider>
    </ShareIntentProvider>
  );
}
