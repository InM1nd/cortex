import { Ionicons } from "@expo/vector-icons";
import { useQuickActionRouting } from "expo-quick-actions/router";
import { Redirect, Tabs, useRouter } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import { useEffect, type ComponentProps } from "react";
import { View, type ColorValue } from "react-native";
import { useApp } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { colors } from "../../src/theme";

type IconName = ComponentProps<typeof Ionicons>["name"];

function icon(name: IconName) {
  return ({ color, size }: { color: ColorValue; size: number }) => (
    <Ionicons name={name} color={typeof color === "string" ? color : colors.textMuted} size={size} />
  );
}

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
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.text,
        headerShadowVisible: false,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelStyle: { fontSize: 13, fontWeight: "600" },
        sceneStyle: { backgroundColor: colors.bg },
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
          tabBarIcon: icon("file-tray-full"),
          ...(proposedCount > 0 ? { tabBarBadge: proposedCount } : {}),
        }}
      />
      <Tabs.Screen name="feed" options={{ title: "Feed", tabBarIcon: icon("albums") }} />
      <Tabs.Screen name="settings" options={{ title: "Settings", tabBarIcon: icon("settings") }} />
    </Tabs>
  );
}
