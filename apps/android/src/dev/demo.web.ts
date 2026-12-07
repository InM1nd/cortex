import type { OutboxSyncEngine } from "../lib/outboxSync";
import type { DemoBridge, DemoNetwork, NetworkState } from "./demo";
import { createMockClient, MockBackend } from "./mockClient";
import { getProjectStyles, loadProjectStyles, setProjectStyle } from "../lib/projectStyle";
import { DEMO_EMAIL, DEMO_PROJECT_STYLES } from "./mockData";

export type { DemoBridge, DemoNetwork, NetworkState } from "./demo";

/** Demo unless the page URL carries `?live=1` (then the real Supabase server from the login form is used). */
const live = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("live") === "1";

/** Seeds the demo project marks where none are saved (first load, and after a sign-out reset them). */
async function seedProjectStyles(): Promise<void> {
  await loadProjectStyles();
  for (const [key, style] of Object.entries(DEMO_PROJECT_STYLES)) {
    if (!getProjectStyles()[key]) await setProjectStyle(key, style);
  }
}

function createDemo(): DemoBridge {
  void seedProjectStyles();
  const backend = new MockBackend();
  const client = createMockClient(backend);
  const networkListeners = new Set<(state: NetworkState) => void>();
  const listeners = new Set<() => void>();
  let mode: DemoNetwork = "online";
  let engine: OutboxSyncEngine | null = null;

  const changed = () => {
    const online = mode !== "offline-failed";
    for (const listener of networkListeners) listener({ isConnected: online, isInternetReachable: online });
    for (const listener of listeners) listener();
  };

  return {
    connection: { url: "https://demo.cortex.local", anonKey: "demo-anon-key-for-the-browser-preview" },
    createClient: () => client,
    attachEngine(next) {
      engine = next;
    },
    addNetworkListener(listener) {
      networkListeners.add(listener);
      listener({ isConnected: mode !== "offline-failed", isInternetReachable: mode !== "offline-failed" });
      return () => networkListeners.delete(listener);
    },
    network: () => mode,
    async setNetwork(next) {
      mode = next;
      if (next === "online") {
        backend.setNetwork("online");
        changed();
        await engine?.retryFailed();
        void engine?.flush({ force: true });
      } else if (next === "syncing") {
        // Uploads hang until the mode changes, so one capture sits in "sending".
        backend.setNetwork("syncing");
        changed();
        await engine?.enqueue({ kind: "text", source: "android", raw_text: "Check how the sync dot looks while a capture uploads" });
        void engine?.flush({ force: true });
      } else {
        // The server rejects one capture for good, then the connection drops.
        backend.setNetwork("rejecting");
        await engine?.enqueue({ kind: "text", source: "android", raw_text: "Captured while the connection dropped: retry once it is back" });
        await engine?.flush({ force: true });
        backend.setNetwork("offline");
        changed();
      }
    },
    async signIn() {
      await client.auth.signInWithPassword({ email: DEMO_EMAIL, password: "demo" });
      await seedProjectStyles();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const demo: DemoBridge | null = live ? null : createDemo();
