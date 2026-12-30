import { Feather } from "@expo/vector-icons";
import { Redirect, Tabs, useRouter } from "expo-router";
import { useEffect, type ComponentProps } from "react";
import { View, type ColorValue } from "react-native";
import { BrandMark } from "../../src/components/BrandMark";
import { useChromeHeader } from "../../src/components/chrome";
import { SyncStatus } from "../../src/components/SyncStatus";
import { useQuickActionRouting, useShareIntentContext } from "../../src/lib/nativeShell";
import { useApp } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { useTheme } from "../../src/state/uiStyle";
import { monoFamily, type Palette } from "../../src/theme";

/** Notes is the start tab: Android back from Projects/Review/Settings returns to Notes and back from Notes exits. */
export const unstable_settings = { initialRouteName: "feed" };

type IconName = ComponentProps<typeof Feather>["name"];

/** Feather glyph with a 2px accent indicator above the active tab and an optional status dot. */
function icon(name: IconName, colors: Palette, dot?: string) {
  return function TabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
    return (
      <View style={{ alignItems: "center" }}>
        <View style={{ position: "absolute", top: -9, width: 20, height: 2, backgroundColor: focused ? colors.accent : "transparent" }} />
        <Feather name={name} color={typeof color === "string" ? color : colors.textMuted} size={19} />
        {dot ? (
          <View
            style={{
              position: "absolute",
              top: -2,
              right: -5,
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: dot,
              borderWidth: 1.5,
              borderColor: colors.chrome,
            }}
          />
        ) : null}
      </View>
    );
  };
}

const badgeStyle = (colors: Palette) => ({
  backgroundColor: colors.accent,
  color: colors.accentText,
  fontSize: 10,
  fontWeight: "700" as const,
  fontFamily: monoFamily,
  minWidth: 17,
  height: 17,
  lineHeight: 17,
});

export default function TabsLayout() {
  const { ready, access, outbox } = useApp();
  const { proposedCount } = useWorkspace();
  const { hasShareIntent } = useShareIntentContext();
  const router = useRouter();
  const { colors } = useTheme();
  const chromeHeader = useChromeHeader();
  useQuickActionRouting();

  const failedOutboxCount = outbox.filter((item) => item.state === "failed").length;

  useEffect(() => {
    if (hasShareIntent) router.navigate("/capture?share=1");
  }, [hasShareIntent, router]);

  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  // An expired session while offline keeps the last user in: capture still queues locally.
  if (!access.allowed) return <Redirect href="/login" />;

  return (
    <Tabs
      backBehavior="initialRoute"
      screenOptions={{
        ...chromeHeader,
        headerTitleAlign: "left",
        headerTitle: ({ children }) => <BrandMark section={children} />,
        headerRight: () => <SyncStatus />,
        tabBarStyle: { backgroundColor: colors.chrome, borderTopColor: colors.border, borderTopWidth: 1, elevation: 0 },
        tabBarActiveTintColor: colors.chromeText,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelStyle: { fontSize: 11, fontWeight: "500" },
        tabBarBadgeStyle: badgeStyle(colors),
        sceneStyle: { backgroundColor: colors.bg },
        animation: "none",
      }}
    >
      <Tabs.Screen name="feed" options={{ title: "Notes", tabBarIcon: icon("file-text", colors) }} />
      <Tabs.Screen name="projects" options={{ title: "Projects", tabBarIcon: icon("folder", colors) }} />
      <Tabs.Screen
        name="inbox"
        options={{
          title: "Review",
          tabBarIcon: icon("inbox", colors),
          ...(proposedCount > 0 ? { tabBarBadge: proposedCount } : {}),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{ title: "Settings", tabBarIcon: icon("settings", colors, failedOutboxCount > 0 ? colors.danger : undefined) }}
      />
      {/* `/` only redirects to Notes (or Capture for legacy `?mode=` links); Capture itself is a root stack screen. */}
      <Tabs.Screen name="index" options={{ href: null }} />
    </Tabs>
  );
}
