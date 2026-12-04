import { describe, expect, it, vi } from "vitest";
import { createUpdater, downloadPercent, updaterReducer, type UpdateHandle, type UpdaterBackend, type UpdaterState } from "./updater.ts";

const idle: UpdaterState = { status: "idle" };

function handle(overrides: Partial<UpdateHandle> = {}): UpdateHandle {
  return {
    version: "0.2.0",
    currentVersion: "0.1.0",
    body: "Новое: обновления",
    date: "2026-12-01",
    downloadAndInstall: async (onEvent) => {
      onEvent({ event: "Started", data: { contentLength: 100 } });
      onEvent({ event: "Progress", data: { chunkLength: 60 } });
      onEvent({ event: "Progress", data: { chunkLength: 40 } });
      onEvent({ event: "Finished" });
    },
    ...overrides,
  };
}

function backend(update: UpdateHandle | null | Error, overrides: Partial<UpdaterBackend> = {}): UpdaterBackend {
  return {
    available: () => true,
    check: () => (update instanceof Error ? Promise.reject(update) : Promise.resolve(update)),
    currentVersion: () => Promise.resolve("0.1.0"),
    relaunch: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe("updaterReducer", () => {
  it("ignores manifests that are not strictly newer", () => {
    for (const version of ["0.1.0", "0.0.9", "garbage", "0.1.0-rc.1"]) {
      expect(updaterReducer(idle, { type: "found", currentVersion: "0.1.0", version }).status, version).toBe("up-to-date");
    }
    expect(updaterReducer(idle, { type: "found", currentVersion: "0.1.0", version: "0.1.1" }).status).toBe("available");
  });

  it("keeps silent startup failures quiet but reports manual ones", () => {
    const silent = updaterReducer({ status: "checking", manual: false }, { type: "fail", message: "offline", manual: false });
    expect(silent).toEqual({ status: "idle" });
    const manual = updaterReducer({ status: "checking", manual: true }, { type: "fail", message: "offline", manual: true });
    expect(manual).toEqual({ status: "error", message: "offline" });
  });

  it("does not restart a check while downloading and caps release notes", () => {
    const downloading: UpdaterState = { status: "downloading", version: "0.2.0", downloaded: 5, total: 10 };
    expect(updaterReducer(downloading, { type: "check", manual: true })).toBe(downloading);
    expect(downloadPercent(downloading)).toBe(50);
    const found = updaterReducer(idle, { type: "found", currentVersion: "0.1.0", version: "0.2.0", notes: "x".repeat(10_000) });
    expect(found.status === "available" && found.notes.length).toBe(4000);
  });
});

describe("createUpdater", () => {
  it("checks, downloads with progress, installs and relaunches", async () => {
    const be = backend(handle());
    const updater = createUpdater(be);
    const seen: string[] = [];
    updater.subscribe(() => seen.push(updater.getState().status));
    await updater.check(true);
    expect(updater.getState()).toMatchObject({ status: "available", version: "0.2.0", notes: "Новое: обновления" });
    await updater.install();
    expect(updater.getState()).toEqual({ status: "restarting", version: "0.2.0" });
    expect(be.relaunch).toHaveBeenCalledOnce();
    expect(seen).toEqual(["checking", "available", "downloading", "downloading", "downloading", "downloading", "restarting"]);
  });

  it("reports up to date when the endpoint has nothing newer", async () => {
    const updater = createUpdater(backend(null));
    await updater.check(true);
    expect(updater.getState()).toEqual({ status: "up-to-date", currentVersion: "0.1.0" });
  });

  it("never relaunches when signature verification fails", async () => {
    const be = backend(handle({ downloadAndInstall: () => Promise.reject(new Error("signature verification failed")) }));
    const updater = createUpdater(be);
    await updater.check(false);
    await updater.install();
    expect(updater.getState()).toMatchObject({ status: "error" });
    expect(String((updater.getState() as { message: string }).message)).toContain("signature");
    expect(be.relaunch).not.toHaveBeenCalled();
  });

  it("is unsupported outside Tauri and quiet when a silent check fails", async () => {
    expect((await (async () => { const u = createUpdater(backend(null, { available: () => false })); await u.check(true); return u.getState(); })()).status).toBe("unsupported");
    const updater = createUpdater(backend(new Error("offline")));
    await updater.check(false);
    expect(updater.getState()).toEqual({ status: "idle" });
  });

  it("install is a no-op without an available update", async () => {
    const be = backend(null);
    const updater = createUpdater(be);
    await updater.install();
    expect(updater.getState()).toEqual({ status: "idle" });
    expect(be.relaunch).not.toHaveBeenCalled();
  });
});
