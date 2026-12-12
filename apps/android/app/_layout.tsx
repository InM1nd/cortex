import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { useChromeHeader } from "../src/components/chrome";
import { WebPreviewFrame } from "../src/dev/WebPreviewFrame";
import { installQuickActions, ShareIntentProvider } from "../src/lib/nativeShell";
import { AppProvider } from "../src/state/app";
import { UiStyleProvider, useTheme } from "../src/state/uiStyle";
import { WorkspaceProvider } from "../src/state/workspace";

export default function RootLayout() {
  useEffect(() => {
    installQuickActions();
  }, []);

  return (
    <ShareIntentProvider>
      <AppProvider>
        <UiStyleProvider>
          <WorkspaceProvider>
            <SafeAreaProvider>
              <ThemedStack />
            </SafeAreaProvider>
          </WorkspaceProvider>
        </UiStyleProvider>
      </AppProvider>
    </ShareIntentProvider>
  );
}

function ThemedStack() {
  const { colors, resolvedTheme } = useTheme();
  const chromeHeader = useChromeHeader();
  return (
    <>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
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
          <Stack.Screen name="capture" options={{ title: "Capture", headerBackVisible: false }} />
          <Stack.Screen name="note/[id]" options={{ title: "Note" }} />
          <Stack.Screen name="trash" options={{ title: "Trash" }} />
        </Stack>
      </WebPreviewFrame>
    </>
  );
}
