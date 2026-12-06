import type { ConnectionConfig } from "../lib/config";
import type { OutboxSyncEngine } from "../lib/outboxSync";
import type { CortexClient } from "../lib/supabase";

/** Network scenarios the browser preview can switch between. */
export type DemoNetwork = "online" | "syncing" | "offline-failed";

export interface NetworkState {
  isConnected: boolean | null;
  isInternetReachable?: boolean | null;
}

/** Browser demo hooks; `demo.web.ts` provides them, Android builds get `null` and never bundle the mock. */
export interface DemoBridge {
  connection: ConnectionConfig;
  createClient(): CortexClient;
  attachEngine(engine: OutboxSyncEngine): void;
  addNetworkListener(listener: (state: NetworkState) => void): () => void;
  network(): DemoNetwork;
  setNetwork(mode: DemoNetwork): Promise<void>;
  /** Signs the demo account back in (after the Login view signed it out). */
  signIn(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export const demo: DemoBridge | null = null;
