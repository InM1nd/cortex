import { SHARED_PROJECT_KEY } from "@cortex/core";
import type { ReviewJob, ReviewQueueStore } from "@cortex/core";
import type { ProposalDraft } from "./accept";
import type { AccountCache } from "./account";
import { FEED_LIMIT, matchesLifecycle, type CaptureRow, type FeedFilter, type FeedNote, type NoteDetail, type ProjectRow } from "./notes";
import type { LocalCapture, OutboxStore } from "./outboxSync";

/** Browser preview stand-in for the SQLite outbox + read cache in `db.ts`; lives for the page session. */
const outbox = new Map<string, LocalCapture>();
const notes = new Map<string, { card: FeedNote; detail: NoteDetail | null }>();
const reviewQueue = new Map<string, ReviewJob<ProposalDraft>>();
let cachedCaptures: CaptureRow[] = [];
let projects: ProjectRow[] = [];
let cacheUser: string | null = null;

export const accountCache: AccountCache = {
  setUser(userId) {
    cacheUser = userId;
  },
  async wipe() {
    notes.clear();
    reviewQueue.clear();
    cachedCaptures = [];
    projects = [];
  },
};

export const sqliteOutboxStore: OutboxStore = {
  async list() {
    return [...outbox.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((item) => structuredClone(item));
  },
  async put(item) {
    outbox.set(item.client_id, structuredClone(item));
  },
  async remove(clientId) {
    outbox.delete(clientId);
  },
};

export async function cacheFeedNotes(rows: readonly FeedNote[]): Promise<void> {
  if (!cacheUser) return;
  for (const card of rows) notes.set(card.id, { card, detail: notes.get(card.id)?.detail ?? null });
}

export async function cacheNoteDetail(detail: NoteDetail): Promise<void> {
  if (!cacheUser) return;
  const { note } = detail;
  const previous = notes.get(note.id)?.card;
  notes.set(note.id, {
    detail,
    card: {
      id: note.id,
      project_key: note.project_key,
      slug: note.slug,
      type: note.type,
      title: note.title,
      summary: note.summary,
      status: note.status,
      reuse_status: note.reuse_status,
      stale: note.stale,
      token_estimate: note.token_estimate,
      tags: note.tags,
      updated_at: note.updated_at,
      attachment_count: detail.attachments.length,
      promotion: previous?.promotion ?? null,
      origin_repo: previous?.origin_repo ?? null,
    },
  });
}

export async function uncacheNotes(ids: readonly string[]): Promise<void> {
  for (const id of ids) notes.delete(id);
}

export async function getCachedNote(id: string): Promise<NoteDetail | null> {
  return cacheUser ? (notes.get(id)?.detail ?? null) : null;
}

export async function searchCachedNotes(filter: FeedFilter): Promise<FeedNote[]> {
  if (!cacheUser) return [];
  const words = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return [...notes.values()]
    .map((entry) => entry.card)
    .filter((card) => filter.includeArchived || card.status !== "archived")
    .filter((card) => matchesLifecycle(card, filter.lifecycle))
    .filter((card) => filter.project === null || card.project_key === filter.project || (card.project_key === SHARED_PROJECT_KEY && card.origin_repo === filter.project))
    .filter((card) => filter.type === null || card.type === filter.type)
    .filter((card) => {
      const text = `${card.title} ${card.summary} ${card.tags.join(" ")}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, FEED_LIMIT);
}

export async function cacheProjects(rows: readonly ProjectRow[]): Promise<void> {
  if (cacheUser) projects = [...rows];
}

export async function getCachedProjects(): Promise<ProjectRow[]> {
  return cacheUser ? [...projects] : [];
}

export const sqliteReviewStore: ReviewQueueStore<ProposalDraft> = {
  async list() {
    return cacheUser ? [...reviewQueue.values()].map((job) => structuredClone(job)) : [];
  },
  async put(job) {
    if (!cacheUser) throw new Error("Sign in to save this decision");
    reviewQueue.set(job.captureId, structuredClone(job));
  },
  async remove(captureId) {
    if (!cacheUser) return;
    reviewQueue.delete(captureId);
  },
};

export async function cacheCaptures(rows: readonly CaptureRow[]): Promise<void> {
  if (cacheUser) cachedCaptures = rows.map((row) => structuredClone(row));
}

export async function getCachedCaptures(): Promise<CaptureRow[]> {
  return cacheUser ? cachedCaptures.map((row) => structuredClone(row)) : [];
}
