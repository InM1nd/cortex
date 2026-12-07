import { useRouter } from "expo-router";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { useApp } from "../state/app";
import { makeStyles, useTheme } from "../state/uiStyle";
import { monoFamily, radius, type Palette } from "../theme";
import { WIDGET } from "../widget/widgetTheme";
import { demo, type DemoNetwork } from "./demo";
import { setFrameRect } from "./frameRect";

type View_ = "app" | "login" | "widget";

const PHONE = { width: 390, height: 844 };
const NETWORKS: { value: DemoNetwork; label: string; dot: keyof Palette }[] = [
  { value: "online", label: "Online", dot: "success" },
  { value: "syncing", label: "Syncing (1)", dot: "warning" },
  { value: "offline-failed", label: "Offline + Failed", dot: "danger" },
];
const VIEWS: { value: View_; label: string }[] = [
  { value: "app", label: "App" },
  { value: "login", label: "Login" },
  { value: "widget", label: "4×1 Widget" },
];

const noop = () => () => undefined;

const PHONE_ID = "cortex-phone";
/** Touch phones show no scrollbar chrome; hide desktop (Windows) scrollbars inside the frame and its sheets (modal portals) only. */
const PHONE_SCOPE = `#${PHONE_ID}, #${PHONE_ID} *, [aria-modal="true"], [aria-modal="true"] *`;
const PHONE_CSS = `:is(${PHONE_SCOPE}) { scrollbar-width: none; -ms-overflow-style: none; }
:is(${PHONE_SCOPE})::-webkit-scrollbar { display: none; width: 0; height: 0; }`;

function usePhoneScrollbarCss() {
  useEffect(() => {
    const style = document.createElement("style");
    style.textContent = PHONE_CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);
}

/**
 * Browser preview shell: on desktop widths the app runs inside a 390×844 phone frame with a
 * Console dev bar (network scenarios, quick views, reset). On phone-width browsers it is invisible.
 */
export function WebPreviewFrame({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions();
  const framed = width > 520;
  const phoneRef = useRef<ComponentRef<typeof View>>(null);
  const styles = useStyles();
  const phoneHeight = Math.min(PHONE.height, Math.max(560, height - 48));
  usePhoneScrollbarCss();

  useEffect(() => {
    if (!framed) {
      setFrameRect(null);
      return;
    }
    const node = phoneRef.current as unknown as HTMLElement | null;
    const box = node?.getBoundingClientRect();
    setFrameRect(box ? { left: box.left, top: box.top, width: box.width, height: box.height } : null);
  }, [framed, width, height]);

  if (!framed) return <>{children}</>;

  return (
    <View style={styles.backdrop}>
      <View style={styles.stage}>
        <DevBar />
        <View ref={phoneRef} nativeID={PHONE_ID} style={[styles.phone, { height: phoneHeight }]}>
          {children}
          <WidgetOverlay />
        </View>
      </View>
    </View>
  );
}

/** Shared between the dev bar and the in-frame widget overlay. */
let currentView: View_ = "app";
const viewListeners = new Set<() => void>();
function setView(next: View_) {
  currentView = next;
  for (const listener of viewListeners) listener();
}
function useView(): View_ {
  return useSyncExternalStore(
    (listener) => {
      viewListeners.add(listener);
      return () => viewListeners.delete(listener);
    },
    () => currentView,
  );
}

function DevBar() {
  const { session, signOut } = useApp();
  const { colors, resolvedTheme, setUiStyle } = useTheme();
  const styles = useStyles();
  const view = useView();
  const network = useSyncExternalStore(demo?.subscribe ?? noop, () => demo?.network() ?? "online");
  const [busy, setBusy] = useState(false);

  const choose = async (next: View_) => {
    setView(next);
    if (next === "login" && session) await signOut();
    if (next !== "login" && !session) await demo?.signIn();
  };

  return (
    <View style={styles.bar}>
      <View style={styles.barHeader}>
        <Text style={styles.brand}>CORTEX</Text>
        <Text style={styles.brandSub}>android · web preview</Text>
      </View>

      {demo ? (
        <>
          <Text style={styles.barLabel}>NETWORK</Text>
          <View style={styles.group}>
            {NETWORKS.map((option, index) => (
              <Row
                key={option.value}
                label={option.label}
                dot={colors[option.dot]}
                active={network === option.value}
                first={index === 0}
                disabled={busy}
                onPress={() => {
                  setBusy(true);
                  void demo?.setNetwork(option.value).finally(() => setBusy(false));
                }}
              />
            ))}
          </View>
        </>
      ) : (
        <Text style={styles.hint}>Live mode: signed in against the server you enter on the login screen.</Text>
      )}

      <Text style={styles.barLabel}>THEME</Text>
      <View style={styles.pills}>
        {(["dark", "light"] as const).map((value) => (
          <Pressable
            key={value}
            accessibilityRole="button"
            accessibilityState={{ selected: resolvedTheme === value }}
            onPress={() => setUiStyle({ theme: value })}
            style={[styles.pill, resolvedTheme === value && { backgroundColor: colors.text, borderColor: colors.text }]}
          >
            <Text style={[styles.pillText, resolvedTheme === value && { color: colors.bg }]}>{value === "dark" ? "Dark" : "Light"}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.barLabel}>VIEW</Text>
      <View style={styles.group}>
        {VIEWS.map((option, index) => (
          <Row key={option.value} label={option.label} active={view === option.value} first={index === 0} onPress={() => void choose(option.value)} />
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => window.location.reload()}
        style={({ pressed }) => [styles.reset, pressed && { backgroundColor: colors.overlay }]}
      >
        <Text style={styles.resetText}>{demo ? "Reset demo" : "Reload"}</Text>
      </Pressable>

      <Text style={styles.hint}>
        {demo ? "Demo data lives in memory; Reset restores it. Add ?live=1 to use a real server." : "Remove ?live=1 for demo data."}
      </Text>
    </View>
  );
}

function Row({
  label,
  dot,
  active,
  first,
  disabled,
  onPress,
}: {
  label: string;
  dot?: string;
  active: boolean;
  first: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled: disabled === true }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, !first && styles.rowDivider, (pressed || active) && { backgroundColor: colors.rowActive }]}
    >
      <View style={[styles.indicator, active && { backgroundColor: colors.accent }]} />
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <Text style={[styles.rowText, active && { color: colors.text }]}>{label}</Text>
    </Pressable>
  );
}

function WidgetOverlay() {
  const view = useView();
  const router = useRouter();
  const styles = useStyles();
  if (view !== "widget") return null;

  const open = (mode: "voice" | "text") => {
    setView("app");
    router.navigate({ pathname: "/capture", params: { mode } });
  };

  return (
    <View style={styles.home}>
      <Text style={styles.clock}>12:30</Text>
      <Text style={styles.date}>Sunday, 6 December</Text>
      <View style={styles.widget}>
        <Pressable accessibilityRole="button" onPress={() => open("voice")} style={[styles.widgetButton, { backgroundColor: WIDGET.primary }]}>
          <Text style={{ color: WIDGET.primaryText, fontSize: 15 }}>●</Text>
          <Text style={[styles.widgetLabel, { color: WIDGET.primaryText }]}>Voice</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => open("text")} style={[styles.widgetButton, { backgroundColor: WIDGET.raised }]}>
          <Text style={{ color: WIDGET.muted, fontSize: 15 }}>✎</Text>
          <Text style={[styles.widgetLabel, { color: WIDGET.text }]}>Text</Text>
        </Pressable>
      </View>
      <Text style={styles.widgetCaption}>Cortex · 4×1 · tap to open Capture</Text>
    </View>
  );
}

const useStyles = makeStyles((colors) => {
  const dark = colors.bg === "#0A0A0A";
  return {
  backdrop: { flex: 1, backgroundColor: dark ? "#050505" : "#E7E7EA", alignItems: "center", justifyContent: "center", padding: 24 },
  stage: { flexDirection: "row", alignItems: "center", gap: 32 },
  phone: {
    width: PHONE.width,
    borderWidth: 1,
    borderColor: colors.input,
    borderRadius: 36,
    overflow: "hidden",
    // Black bottom bezel so the tab labels clear the rounded corners.
    paddingBottom: 14,
    backgroundColor: colors.chrome,
    boxShadow: dark ? "0 30px 80px rgba(0,0,0,0.6), 0 0 0 6px #0B0B0B" : "0 30px 80px rgba(24,24,27,0.18), 0 0 0 6px #D4D4D8",
  },
  bar: { width: 232, gap: 10 },
  barHeader: { marginBottom: 6 },
  brand: { fontFamily: monoFamily, fontSize: 13, fontWeight: "700", color: colors.text, letterSpacing: 2 },
  brandSub: { fontFamily: monoFamily, fontSize: 11, color: colors.textFaint, marginTop: 2 },
  barLabel: { fontFamily: monoFamily, fontSize: 10.5, color: colors.textFaint, letterSpacing: 1, marginTop: 8 },
  group: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 9, height: 36, paddingRight: 12 },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  indicator: { width: 2, alignSelf: "stretch", backgroundColor: "transparent", marginRight: 8 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  rowText: { fontSize: 13, color: colors.textMuted },
  reset: {
    marginTop: 10,
    height: 34,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.input,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  resetText: { fontSize: 13, fontWeight: "500", color: colors.text },
  pills: { flexDirection: "row", gap: 6 },
  pill: {
    flex: 1,
    height: 32,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  pillText: { fontSize: 13, fontWeight: "500", color: colors.textMuted },
  hint: { fontSize: 11.5, lineHeight: 16, color: colors.textFaint },
  home: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: dark ? "#050505" : "#E7E7EA", alignItems: "center", paddingTop: 120, paddingHorizontal: 16 },
  clock: { fontFamily: monoFamily, fontSize: 64, fontWeight: "200", color: colors.text, fontVariant: ["tabular-nums"] },
  date: { fontSize: 14, color: colors.textMuted, marginBottom: 48 },
  widget: {
    flexDirection: "row",
    alignSelf: "stretch",
    height: 64,
    padding: 5,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: WIDGET.border,
    backgroundColor: WIDGET.bg,
  },
  widgetButton: { flex: 1, marginHorizontal: 3, borderRadius: 10, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  widgetLabel: { fontSize: 15, fontWeight: "600" },
  widgetCaption: { fontFamily: monoFamily, fontSize: 11, color: colors.textFaint, marginTop: 12 },
};
});
