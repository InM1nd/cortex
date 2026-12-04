import { isNewerVersion } from "@cortex/core";
import { useSyncExternalStore } from "react";
import { isTauri } from "./tauriBridge.ts";

/**
 * Auto-update from GitHub Releases. tauri-plugin-updater fetches `latest.json`, downloads the
 * `.app.tar.gz` and verifies its Ed25519 (minisign) signature against `plugins.updater.pubkey`
 * before installing; tauri-plugin-process relaunches. This module is the UI state machine.
 */

export const MAX_NOTES_CHARS = 4000;

export type UpdaterState =
  | { status: "idle" }
  | { status: "unsupported" }
  | { status: "checking"; manual: boolean }
  | { status: "up-to-date"; currentVersion: string }
  | { status: "available"; currentVersion: string; version: string; notes: string; date: string | null }
  | { status: "downloading"; version: string; downloaded: number; total: number | null }
  | { status: "restarting"; version: string }
  | { status: "error"; message: string };

export type UpdaterEvent =
  | { type: "check"; manual: boolean }
  | { type: "unsupported" }
  | { type: "none"; currentVersion: string }
  | { type: "found"; currentVersion: string; version: string; notes?: string | null | undefined; date?: string | null | undefined }
  | { type: "download-started"; total: number | null }
  | { type: "download-progress"; chunk: number }
  | { type: "installed" }
  | { type: "fail"; message: string; manual: boolean };

const busy = (state: UpdaterState) => state.status === "downloading" || state.status === "restarting";

export function updaterReducer(state: UpdaterState, event: UpdaterEvent): UpdaterState {
  switch (event.type) {
    case "check":
      return busy(state) || state.status === "checking" ? state : { status: "checking", manual: event.manual };
    case "unsupported":
      return { status: "unsupported" };
    case "none":
      return { status: "up-to-date", currentVersion: event.currentVersion };
    case "found":
      // The plugin already compares versions; a manifest that is not strictly newer is ignored.
      if (!isNewerVersion(event.version, event.currentVersion)) return { status: "up-to-date", currentVersion: event.currentVersion };
      return {
        status: "available",
        currentVersion: event.currentVersion,
        version: event.version,
        notes: (event.notes ?? "").trim().slice(0, MAX_NOTES_CHARS),
        date: event.date ?? null,
      };
    case "download-started":
      if (state.status === "available") return { status: "downloading", version: state.version, downloaded: 0, total: event.total };
      return state.status === "downloading" ? { ...state, downloaded: 0, total: event.total } : state;
    case "download-progress":
      return state.status === "downloading" ? { ...state, downloaded: state.downloaded + event.chunk } : state;
    case "installed":
      return state.status === "downloading" ? { status: "restarting", version: state.version } : state;
    case "fail":
      // A silent startup check never bothers the user; a manual check or an install shows the error.
      if (!event.manual && state.status === "checking") return { status: "idle" };
      return { status: "error", message: event.message };
  }
}

export function downloadPercent(state: UpdaterState): number | null {
  if (state.status !== "downloading" || !state.total) return null;
  return Math.min(100, Math.round((state.downloaded / state.total) * 100));
}

type DownloadEvent =
  | { event: "Started"; data: { contentLength?: number } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

export interface UpdateHandle {
  version: string;
  currentVersion: string;
  body?: string | undefined;
  date?: string | undefined;
  downloadAndInstall(onEvent: (event: DownloadEvent) => void): Promise<void>;
}

export interface UpdaterBackend {
  available(): boolean;
  check(): Promise<UpdateHandle | null>;
  currentVersion(): Promise<string>;
  relaunch(): Promise<void>;
}

export const tauriBackend: UpdaterBackend = {
  available: isTauri,
  async check() {
    const { check } = await import("@tauri-apps/plugin-updater");
    return check();
  },
  async currentVersion() {
    const { getVersion } = await import("@tauri-apps/api/app");
    return getVersion();
  },
  async relaunch() {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  },
};

export interface Updater {
  getState(): UpdaterState;
  subscribe(listener: () => void): () => void;
  check(manual: boolean): Promise<void>;
  install(): Promise<void>;
}

export function createUpdater(backend: UpdaterBackend): Updater {
  let state: UpdaterState = { status: "idle" };
  let pending: UpdateHandle | null = null;
  const listeners = new Set<() => void>();
  const dispatch = (event: UpdaterEvent) => {
    const next = updaterReducer(state, event);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async check(manual) {
      if (!backend.available()) return dispatch({ type: "unsupported" });
      if (state.status === "checking" || busy(state)) return;
      dispatch({ type: "check", manual });
      try {
        const update = await backend.check();
        if (!update) {
          pending = null;
          return dispatch({ type: "none", currentVersion: await backend.currentVersion() });
        }
        pending = update;
        dispatch({ type: "found", currentVersion: update.currentVersion, version: update.version, notes: update.body, date: update.date });
      } catch (error) {
        dispatch({ type: "fail", message: `Не удалось проверить обновления: ${message(error)}`, manual });
      }
    },
    async install() {
      if (state.status !== "available" || !pending) return;
      const update = pending;
      dispatch({ type: "download-started", total: null });
      try {
        // Rejects when the signature does not match the bundled public key; nothing is installed then.
        await update.downloadAndInstall((event) => {
          if (event.event === "Started") dispatch({ type: "download-started", total: event.data.contentLength ?? null });
          else if (event.event === "Progress") dispatch({ type: "download-progress", chunk: event.data.chunkLength });
        });
        dispatch({ type: "installed" });
        await backend.relaunch();
      } catch (error) {
        dispatch({ type: "fail", message: `Не удалось установить обновление: ${message(error)}`, manual: true });
      }
    },
  };
}

export const updater = createUpdater(tauriBackend);

export function useUpdater(): UpdaterState {
  return useSyncExternalStore(updater.subscribe, updater.getState, updater.getState);
}
