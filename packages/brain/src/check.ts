import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { detectRepo, git, matchProject, repoKeys, type ProjectRef, type RepoInfo } from "./repo.ts";
import type { NoteDoc } from "./store.ts";

export const TABULA_ENTRY_PATH = ".tabula/ENTRY.md";

export interface CheckStore {
  listSourcedNotes(repoKeys: readonly string[]): Promise<NoteDoc[]>;
  updateNote(id: string, patch: { stale: boolean }): Promise<void>;
  listProjects(): Promise<(ProjectRef & { tabula_entry_path?: string | null })[]>;
  setTabulaEntryPath(projectKey: string, path: string): Promise<void>;
}

export interface NoteFreshness {
  id: string;
  title: string;
  path: string;
  stale: boolean;
  changed: boolean;
  reason: "match" | "modified" | "missing";
}

export interface CheckReport {
  repoKey: string;
  notes: NoteFreshness[];
  tabula: string | null;
  /** Set when this run recorded `.tabula/ENTRY.md` on the project card. */
  tabulaRecorded: string | null;
}

/**
 * Compares each sourced note's `blob_sha` with `git hash-object <path>` and flips `stale` both
 * ways: a file that changed back to the recorded content is fresh again.
 */
export async function checkFreshness(store: CheckStore, dir: string): Promise<CheckReport> {
  const repo = detectRepo(dir);
  if (!repo) throw new Error(`not a git repository: ${resolve(dir)}`);
  const notes: NoteFreshness[] = [];
  for (const note of await store.listSourcedNotes(repoKeys(repo))) {
    const { path, blob_sha: blobSha } = note.source;
    if (!path || !blobSha) continue;
    const absolute = join(repo.root, path);
    const hash = existsSync(absolute) ? git(["hash-object", "--", path], repo.root) : null;
    const reason = hash === null ? "missing" : hash === blobSha ? "match" : "modified";
    const stale = reason !== "match";
    const changed = stale !== note.stale;
    if (changed) await store.updateNote(note.id, { stale });
    notes.push({ id: note.id, title: note.title, path, stale, changed, reason });
  }
  return { repoKey: repo.key, notes, tabula: tabulaSummary(dir), tabulaRecorded: await recordTabulaEntry(store, dir, repo) };
}

/** Points the repo's project card at its Tabula guide, once the guide exists. */
async function recordTabulaEntry(store: CheckStore, dir: string, repo: RepoInfo): Promise<string | null> {
  if (!existsSync(join(dir, TABULA_ENTRY_PATH))) return null;
  const project = matchProject(await store.listProjects(), repo);
  if (!project || project.tabula_entry_path === TABULA_ENTRY_PATH) return null;
  await store.setTabulaEntryPath(project.key, TABULA_ENTRY_PATH);
  return project.key;
}

/** `tabula check --json` summary when the repo has a Tabula guide and the CLI is installed. */
export function tabulaSummary(dir: string): string | null {
  if (!existsSync(join(dir, ".tabula", "ENTRY.md"))) return null;
  let out: string;
  try {
    out = execFileSync("tabula", ["check", dir, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    // `tabula check` exits non-zero when sections are stale but still prints its report.
    const { stdout, code } = error as { stdout?: unknown; code?: unknown };
    if (code === "ENOENT") return null;
    if (typeof stdout !== "string" || stdout.trim() === "") return "tabula: check failed";
    out = stdout;
  }
  try {
    return summarizeTabula(JSON.parse(out) as unknown);
  } catch {
    return `tabula: ${out.trim().split("\n")[0] ?? ""}`;
  }
}

const TabulaReportSchema = z.object({
  status: z.string(),
  changed: z.array(z.string()).default([]),
  affected_sections: z.array(z.string()).default([]),
});

/** One line from `tabula check --json`: `{ status, changed[], affected_sections[], ... }`. */
export function summarizeTabula(report: unknown): string {
  const parsed = TabulaReportSchema.safeParse(report);
  if (!parsed.success) return `tabula: ${JSON.stringify(report).slice(0, 200)}`;
  const { status, changed, affected_sections: affected } = parsed.data;
  const files = changed.length > 0 ? ` (${changed.slice(0, 10).join(", ")}${changed.length > 10 ? ", …" : ""})` : "";
  return `tabula: ${status} · ${changed.length} changed source(s)${files} · ${affected.length} affected section(s)`;
}

export function formatCheckReport(report: CheckReport): string {
  const lines = [`repo ${report.repoKey}: ${report.notes.length} sourced note(s)`];
  for (const note of report.notes) {
    const mark = note.stale ? "⚠ stale" : "ok";
    lines.push(`${mark} · ${note.id} · ${note.path} (${note.reason}${note.changed ? ", updated" : ""}) — ${note.title}`);
  }
  if (report.tabula) lines.push(report.tabula);
  if (report.tabulaRecorded) lines.push(`project ${report.tabulaRecorded}: tabula_entry_path = ${TABULA_ENTRY_PATH}`);
  return lines.join("\n");
}
