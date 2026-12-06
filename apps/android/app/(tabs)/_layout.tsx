import { Feather } from "@expo/vector-icons";
import { Redirect, Tabs, useRouter } from "expo-router";
import { useEffect, type ComponentProps } from "react";
import { View, type ColorValue } from "react-native";
import { chromeHeader } from "../../src/components/chrome";
import { SyncStatus } from "../../src/components/SyncStatus";
import { useQuickActionRouting, useShareIntentContext } from "../../src/lib/nativeShell";
import { useApp } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { colors, monoFamily } from "../../src/theme";

type IconName = ComponentProps<typeof Feather>["name"];

/** Feather glyph with a 2px vermilion indicator above the active tab. */
function icon(name: IconName) {
  return function TabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
    return (
      <View style={{ alignItems: "center" }}>
        <View style={{ position: "absolute", top: -9, width: 20, height: 2, backgroundColor: focused ? colors.accent : "transparent" }} />
        <Feather name={name} color={typeof color === "string" ? color : colors.textMuted} size={19} />
      </View>
    );
  };
}

const badgeStyle = {
  backgroundColor: colors.accent,
  color: colors.accentText,
  fontSize: 10,
  fontWeight: "700" as const,
  fontFamily: monoFamily,
  minWidth: 17,
  height: 17,
  lineHeight: 17,
};

export default function TabsLayout() {
  const { ready, access, outbox } = useApp();
  const { proposedCount } = useWorkspace();
  const { hasShareIntent } = useShareIntentContext();
  const router = useRouter();
  useQuickActionRouting();

  useEffect(() => {
    if (hasShareIntent) router.navigate("/");
  }, [hasShareIntent, router]);

  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  // An expired session while offline keeps the last user in: capture still queues locally.
  if (!access.allowed) return <Redirect href="/login" />;

  return (
    <Tabs
      screenOptions={{
        ...chromeHeader,
        headerTitleAlign: "left",
        headerRight: () => <SyncStatus />,
        tabBarStyle: { backgroundColor: colors.chrome, borderTopColor: colors.surfaceRaised, borderTopWidth: 1, elevation: 0 },
        tabBarActiveTintColor: colors.chromeText,
        tabBarInactiveTintColor: "#6B6B6B",
        tabBarLabelStyle: { fontSize: 11, fontWeight: "500" },
        tabBarBadgeStyle: badgeStyle,
        sceneStyle: { backgroundColor: colors.bg },
        animation: "none",
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Capture",
          tabBarIcon: icon("mic"),
          ...(outbox.length > 0 ? { tabBarBadge: outbox.length } : {}),
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          title: "Inbox",
          tabBarIcon: icon("inbox"),
          ...(proposedCount > 0 ? { tabBarBadge: proposedCount } : {}),
        }}
      />
      <Tabs.Screen name="feed" options={{ title: "Notes", tabBarIcon: icon("file-text") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("settings") }} />
    </Tabs>
  );
}
