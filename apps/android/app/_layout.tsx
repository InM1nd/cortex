import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { chromeHeader } from "../src/components/chrome";
import { WebPreviewFrame } from "../src/dev/WebPreviewFrame";
import { installQuickActions, ShareIntentProvider } from "../src/lib/nativeShell";
import { AppProvider } from "../src/state/app";
import { WorkspaceProvider } from "../src/state/workspace";
import { colors } from "../src/theme";

export default function RootLayout() {
  useEffect(() => {
    installQuickActions();
  }, []);

  return (
    <ShareIntentProvider>
      <AppProvider>
        <WorkspaceProvider>
          <SafeAreaProvider>
            <StatusBar style="light" />
            <WebPreviewFrame>
              <Stack
                screenOptions={{
                  ...chromeHeader,
                  contentStyle: { backgroundColor: colors.bg },
                  animation: "none",
                }}
              >
                <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                <Stack.Screen name="login" options={{ headerShown: false }} />
                <Stack.Screen name="capture" options={{ headerShown: false }} />
                <Stack.Screen name="note/[id]" options={{ title: "Note" }} />
              </Stack>
            </WebPreviewFrame>
          </SafeAreaProvider>
        </WorkspaceProvider>
      </AppProvider>
    </ShareIntentProvider>
  );
}
