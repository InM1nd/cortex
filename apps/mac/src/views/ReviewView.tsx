import { NoteTypeSchema, SHARED_PROJECT_KEY, TriageResultSchema, type NoteType } from "@cortex/core";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { DraftEditor } from "../components/DraftEditor.tsx";
import { Dropdown } from "../components/Dropdown.tsx";
import { AddProjectModal, ProjectSelect } from "../components/ProjectSelect.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { Resizer, savedWidth } from "../components/Resizer.tsx";
import { Icon, type IconName } from "../components/icons.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { Button, Empty, ErrorText } from "../components/ui.tsx";
import { linkKindLabel, noteTypeLabel, plural, projectColor, relativeTime, sourceLabel, timeAgo } from "../labels.ts";
import {
  acceptProposal,
  assignNewProject,
  draftFromProposal,
  draftsProblem,
  resolveNewProject,
  suggestedProjects,
  validateDraft,
  type ProposalDraft,
} from "../lib/accept.ts";
import { batchPayload, formatSource, type HarvestDecision, type HarvestDraft } from "../lib/harvest.ts";
import { applyBatchStatus, fetchHarvestDrafts, supabaseAcceptApi, type CaptureRow, type ProjectRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import type { MacReviewJob } from "../lib/reviewQueue.ts";
import { currentShortcut, prettyShortcut } from "../lib/shortcut.ts";
import { confirmAction } from "../lib/tauriBridge.ts";
import { useClient } from "../state/app.tsx";
import { navigate, noteHref } from "../state/route.ts";
import { reviewLayout } from "../state/uiStyle.ts";
import { useWorkspace } from "../state/workspace.tsx";

/** Everything that waits for a decision: triaged captures, notes Harvest found in code, captures that failed to sort. */
type Item =
  | { kind: "capture"; key: string; at: string; capture: CaptureRow }
  | { kind: "code"; key: string; at: string; draft: HarvestDraft }
  | { kind: "failed"; key: string; at: string; capture: CaptureRow };
type Filter = "all" | "capture" | "code";
type Busy = "keep" | "board" | "dismiss" | "batch" | "project" | null;

const SOURCE_ICON: Record<string, IconName> = { mac: "mac", android: "phone", share: "share", mcp: "terminal", tandem: "terminal" };
/** List group for failed captures; always first because nothing else happens until you act. */
const ATTENTION = "\u0000attention";
/** Inside a group: what needs fixing, then your own thoughts, then what Harvest found. */
const KIND_RANK: Record<Item["kind"], number> = { failed: 0, capture: 1, code: 2 };
const UNDO_MS = 5000;

function itemGroup(item: Item, projects: readonly ProjectRow[]): string | null {
  if (item.kind === "failed") return ATTENTION;
  if (item.kind === "code") return item.draft.project_key;
  return proposalDrafts(item.capture, projects)[0]?.project_key ?? null;
}

function itemIcon(item: Item): IconName {
  if (item.kind === "failed") return "alert";
  if (item.kind === "code") return "code";
  return item.capture.kind === "audio" ? "mic" : (SOURCE_ICON[item.capture.source] ?? "mac");
}

function proposalDrafts(capture: CaptureRow, projects: readonly ProjectRow[]): ProposalDraft[] {
  const parsed = TriageResultSchema.safeParse(capture.proposal);
  return parsed.success ? parsed.data.items.map(draftFromProposal).map((draft) => resolveNewProject(draft, projects)) : [];
}

function itemTitle(item: Item, drafts: ProposalDraft[] | undefined): string {
  if (item.kind === "code") return item.draft.title;
  if (item.kind === "failed") return item.capture.raw_text ?? item.capture.transcript ?? "Voice note";
  return drafts?.[0]?.title ?? item.capture.raw_text ?? "Capture";
}

/** Single-key shortcuts must not fire while typing or when a focused control would also react. */
function ignoreKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return true;
  const target = event.target;
  return target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, button, a, .cm-editor") !== null);
}

export function ReviewView() {
  const client = useClient();
  const { captures, projects, projectName, addProject, index, notesVersion, reload, reviewJobs, queueReview, retryReview, dropReview } = useWorkspace();
  const [code, setCode] = useState<HarvestDraft[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [edited, setEdited] = useState<Record<string, ProposalDraft[]>>({});
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const [listWidth] = useState(() => savedWidth("cortex.review.width", 340));
  const titles = useMemo(() => new Map(index.map((note) => [note.id, note.title])), [index]);

  const loadCode = useCallback(async () => {
    try {
      setCode(await fetchHarvestDrafts(client));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [client]);

  useEffect(() => {
    void loadCode();
  }, [loadCode, notesVersion]);

  // Real projects in workspace order, then Shared, then no project.
  const projectRank = useMemo(() => new Map(projects.map((p, i) => [p.key, p.key === SHARED_PROJECT_KEY ? 1000 : i])), [projects]);
  const groupRank = (group: string | null) => (group === ATTENTION ? -1 : group === null ? 2000 : (projectRank.get(group) ?? 999));

  const all = useMemo((): Item[] => {
    const fromCaptures = captures.flatMap((capture): Item[] => {
      if (capture.status === "failed") return [{ kind: "failed", key: `c:${capture.id}`, at: capture.created_at, capture }];
      if (capture.status === "proposed" && proposalDrafts(capture, projects).length > 0) return [{ kind: "capture", key: `c:${capture.id}`, at: capture.created_at, capture }];
      return [];
    });
    const fromCode = code.map((draft): Item => ({ kind: "code", key: `n:${draft.id}`, at: draft.updated_at, draft }));
    // Display order is also J/K order: group, then importance, then newest.
    return [...fromCaptures, ...fromCode]
      .filter((item) => !done.has(item.key))
      .sort((a, b) => groupRank(itemGroup(a, projects)) - groupRank(itemGroup(b, projects)) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.at.localeCompare(a.at));
  }, [captures, code, done, projectRank]);
  const items = filter === "all" ? all : all.filter((item) => (filter === "code" ? item.kind === "code" : item.kind !== "code"));
  const sorting = captures.filter((c) => c.status === "queued" || c.status === "transcribing" || c.status === "triaging");
  const groupCounts = new Map<string | null, number>();
  for (const item of items) {
    const group = itemGroup(item, projects);
    groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
  }

  const position = Math.max(0, items.findIndex((item) => item.key === selectedKey));
  const selected = items[position] ?? null;
  const currentDrafts = (map: typeof edited, item: Extract<Item, { kind: "capture" }>) =>
    map[item.key]?.map((draft) => resolveNewProject(draft, projects)) ?? proposalDrafts(item.capture, projects);
  const drafts = (item: Item | null) => (item?.kind === "capture" ? currentDrafts(edited, item) : undefined);
  const selectedDrafts = drafts(selected);

  const select = (index: number) => {
    const next = items[Math.min(Math.max(index, 0), items.length - 1)];
    if (next) setSelectedKey(next.key);
    setEditing(false);
  };

  // Hide now and land on the item that took its place; realtime reload confirms.
  const hide = (item: Item) => {
    const after = items.filter((i) => i.key !== item.key);
    setSelectedKey(after[Math.min(position, after.length - 1)]?.key ?? null);
    setDone((set) => new Set(set).add(item.key));
    setEditing(false);
  };
  const unhide = (key: string) =>
    setDone((set) => {
      const next = new Set(set);
      next.delete(key);
      return next;
    });

  // Keep / Dismiss wait UNDO_MS before reaching the server, so Undo (or ⌘Z) is a real undo.
  const pending = useRef<{ item: Item; commit: () => Promise<void>; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const flush = useCallback(async () => {
    const job = pending.current;
    if (!job) return;
    pending.current = null;
    clearTimeout(job.timer);
    setToast(null);
    try {
      await job.commit();
      void reload();
    } catch (e) {
      setError(errorMessage(e));
      unhide(job.item.key);
    }
  }, [reload]);
  const undo = () => {
    const job = pending.current;
    if (!job) return;
    pending.current = null;
    clearTimeout(job.timer);
    setToast(null);
    unhide(job.item.key);
    setSelectedKey(job.item.key);
  };
  // Leaving Review sends whatever is still waiting.
  useEffect(() => () => void flush(), [flush]);

  const run = async (kind: Busy, item: Item, action: () => Promise<void>) => {
    setError(null);
    if (kind === "board") {
      // Opens the note to pick a board, so it can't wait for an undo window.
      setBusy(kind);
      try {
        await action();
        hide(item);
        void reload();
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy(null);
      }
      return;
    }
    void flush();
    hide(item);
    const title = itemTitle(item, drafts(item));
    const short = title.length > 40 ? `${title.slice(0, 38)}…` : title;
    pending.current = { item, commit: action, timer: setTimeout(() => void flush(), UNDO_MS) };
    setToast(item.kind === "failed" ? (kind === "dismiss" ? `Dismissed “${short}”` : `Sorting “${short}” again`) : kind === "dismiss" ? `Dismissed “${short}”` : `Kept “${short}”`);
  };

  const waitingPanel = (
    <WaitingForServer
      jobs={reviewJobs}
      onRetry={(id) => void retryReview(id)}
      onDrop={(id) => {
        unhide(`c:${id}`); // the capture comes back to the list
        void dropReview(id);
      }}
    />
  );

  const decideCode = (item: Extract<Item, { kind: "code" }>, decision: HarvestDecision) => {
    const payload = batchPayload([item.draft], decision);
    return payload ? applyBatchStatus(client, payload).then(() => undefined) : Promise.resolve();
  };

  // Capture decisions go through the local queue: saved first, so a server that is off can't undo them.
  const queueDecision = (item: Extract<Item, { kind: "capture" | "failed" }>, decision: MacReviewJob["decision"]) =>
    queueReview({ captureId: item.capture.id, title: itemTitle(item, drafts(item)), decision });

  const keep = (item: Item | null, board = false) => {
    if (!item || busy) return;
    if (item.kind === "code") return void run("keep", item, () => decideCode(item, "accept"));
    if (item.kind === "failed") return void run("keep", item, () => queueDecision(item, { kind: "requeue" }));
    const list = drafts(item) ?? [];
    const problem = draftsProblem(list);
    if (problem) return setError(problem);
    if (!board) return void run("keep", item, () => queueDecision(item, { kind: "accept", drafts: list }));
    // Opening the board needs the new note's id, so this one can't wait for the server.
    void run("board", item, async () => {
      const result = await acceptProposal(supabaseAcceptApi(client), item.capture.id, list);
      const first = result.noteIds[0];
      if (board && first) navigate(noteHref(first, true));
    });
  };

  const dismiss = (item: Item | null) => {
    if (!item || busy) return;
    void run("dismiss", item, () =>
      item.kind === "code" ? decideCode(item, "reject") : queueDecision(item, { kind: "discard" }),
    );
  };

  const edit = (item: Item | null) => {
    if (!item) return;
    if (item.kind === "code") navigate(noteHref(item.draft.id));
    else if (item.kind === "capture") setEditing((on) => !on);
  };

  /** Creates a suggested project and moves the capture's waiting notes into it; Keep stays blocked meanwhile. */
  const createProject = async (item: Extract<Item, { kind: "capture" }>, suggestedKey: string, key: string, title: string) => {
    setError(null);
    setSelectedKey(item.key); // the item changes group, so its position in the list moves
    setBusy("project");
    try {
      const created = await addProject(key, title);
      setEdited((map) => ({ ...map, [item.key]: assignNewProject(currentDrafts(map, item), suggestedKey, created.key) }));
    } finally {
      setBusy(null);
    }
  };

  const batch = async (decision: HarvestDecision) => {
    const targets = items.filter((i): i is Extract<Item, { kind: "code" }> => i.kind === "code");
    const payload = batchPayload(targets.map((t) => t.draft), decision);
    if (!payload) return;
    const verb = decision === "accept" ? "Keep" : "Dismiss";
    if (decision === "reject" && !(await confirmAction(`Dismiss ${plural(targets.length, "suggestion")} found in code?`, verb))) return;
    setBusy("batch");
    try {
      await applyBatchStatus(client, payload);
      setDone((set) => new Set([...set, ...targets.map((t) => t.key)]));
      void reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey && !event.shiftKey && event.key === "z" && pending.current && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
        event.preventDefault();
        undo();
        return;
      }
      if (ignoreKey(event) || busy) return;
      const key = event.key;
      if (editing) {
        if (key === "Escape") setEditing(false);
        return;
      }
      if (key === "j" || key === "ArrowDown") select(position + 1);
      else if (key === "k" || key === "ArrowUp") select(position - 1);
      else if (key === "Enter") keep(selected);
      else if (key === "b" && selected?.kind === "capture") keep(selected, true);
      else if (key === "e") edit(selected);
      else if (key === "Backspace" || key === "Delete") dismiss(selected);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const layout = reviewLayout.use();
  const next = items.slice(position + 1, position + 4);
  const counts = { all: all.length, capture: all.filter((i) => i.kind !== "code").length, code: all.filter((i) => i.kind === "code").length };
  const invalid = selectedDrafts?.some((d) => d.include && validateDraft(d).length > 0) ?? false;

  return (
    <section className={`review layout-${layout}`}>
      <header className="view-head review-head" data-tauri-drag-region>
        <h1>Review</h1>
        <div className="segmented" role="tablist" aria-label="Show">
          {(["all", "capture", "code"] as const).map((value) => (
            <button key={value} type="button" role="tab" aria-selected={filter === value} className={filter === value ? "active" : ""} onClick={() => (setFilter(value), setEditing(false))}>
              {value === "all" ? "All" : value === "capture" ? "Your captures" : "Found in code"} <span className="seg-count">{counts[value]}</span>
            </button>
          ))}
        </div>
        <span className="grow" data-tauri-drag-region />
        {filter === "code" && counts.code > 1 && (
          <span className="row">
            <Button variant="ghost" busy={busy === "batch"} onClick={() => void batch("reject")}>
              Dismiss all
            </Button>
            <Button busy={busy === "batch"} onClick={() => void batch("accept")}>
              Keep all {counts.code}
            </Button>
          </span>
        )}
        <div className="segmented" role="group" aria-label="Layout">
          <button type="button" className={layout === "cards" ? "active" : ""} onClick={() => reviewLayout.set("cards")} title="One card at a time">
            <Icon name="cards" />
            Cards
          </button>
          <button type="button" className={layout === "list" ? "active" : ""} onClick={() => reviewLayout.set("list")} title="Queue beside the detail">
            <Icon name="rows" />
            List
          </button>
        </div>
        {selected && (
          <span className="review-progress">
            {position + 1} of {items.length} · <kbd>J</kbd> <kbd>K</kbd>
          </span>
        )}
      </header>

      <div className="review-body" ref={body} style={{ "--list-w": `${listWidth}px` } as CSSProperties}>
        <aside className="review-list" aria-label="Waiting for review">
          <div className="review-rows">
            {items.map((item, i) => {
              const group = itemGroup(item, projects);
              const startsGroup = i === 0 || itemGroup(items[i - 1]!, projects) !== group;
              return (
                <Fragment key={item.key}>
                  {startsGroup && (
                    <div className={`list-group${group === ATTENTION ? " list-group-attention" : ""}`}>
                      {group === ATTENTION ? <Icon name="alert" /> : <span className="dot" style={{ background: projectColor(group) }} />}
                      <span className="grow truncate">{group === ATTENTION ? "Needs attention" : projectName(group)}</span>
                      <small>{groupCounts.get(group)}</small>
                    </div>
                  )}
                  <button type="button" className={`review-row review-row-${item.kind}${item === selected ? " active" : ""}`} onClick={() => select(i)}>
                    <Icon name={itemIcon(item)} className="review-row-icon" />
                    <span className="review-row-main">
                      <span className="review-row-title truncate">{itemTitle(item, drafts(item))}</span>
                      <span className="review-row-meta truncate">{rowMeta(item, drafts(item))}</span>
                    </span>
                    <small className="review-row-time">{relativeTime(item.at)}</small>
                  </button>
                </Fragment>
              );
            })}
          </div>
          {waitingPanel}
          <Sorting captures={sorting} />
        </aside>
        <Resizer target={body} storageKey="cortex.review.width" fallback={340} />

        <div className="review-stage">
          {!selected ? (
            <Empty>
              <strong className="empty-title">All clear</strong>
              Nothing becomes a note without you. Thoughts you capture (<kbd>{prettyShortcut(currentShortcut())}</kbd>, voice, Share on Android) and notes
              Harvest finds in your code wait here until you keep or dismiss them.
            </Empty>
          ) : (
            <div className="review-stack">
              {layout === "cards" && items.length > 2 && <div className="ghost-card g2" />}
              {layout === "cards" && items.length > 1 && <div className="ghost-card g1" />}
              <article className="review-card" key={selected.key}>
                {selected.kind === "capture" ? (
                  <CaptureSuggestion
                    capture={selected.capture}
                    drafts={selectedDrafts ?? []}
                    editing={editing}
                    titles={titles}
                    projects={projects}
                    addProject={addProject}
                    busy={busy}
                    createProject={(suggestedKey, key, title) => createProject(selected, suggestedKey, key, title)}
                    onError={(e) => setError(errorMessage(e))}
                    onChange={(list) => setEdited((map) => ({ ...map, [selected.key]: list }))}
                  />
                ) : selected.kind === "code" ? (
                  <CodeSuggestion draft={selected.draft} />
                ) : (
                  <FailedCapture capture={selected.capture} />
                )}
                <ErrorText>{error}</ErrorText>
                <footer className="review-actions">
                  <Button variant="ghost" busy={busy === "dismiss"} disabled={busy !== null} onClick={() => dismiss(selected)}>
                    Dismiss <kbd>⌫</kbd>
                  </Button>
                  <span className="grow" />
                  {selected.kind !== "failed" && (
                    <Button disabled={busy !== null} onClick={() => edit(selected)}>
                      {selected.kind === "code" ? "Open note" : editing ? "Done editing" : "Edit"} <kbd>E</kbd>
                    </Button>
                  )}
                  {selected.kind === "capture" && (
                    <Button busy={busy === "board"} disabled={busy !== null || invalid} onClick={() => keep(selected, true)}>
                      Keep &amp; send to board <kbd>B</kbd>
                    </Button>
                  )}
                  <Button variant="primary" busy={busy === "keep"} disabled={busy !== null || invalid} onClick={() => keep(selected)}>
                    {selected.kind === "failed" ? "Try again" : selectedDrafts && selectedDrafts.filter((d) => d.include).length > 1 ? `Keep ${selectedDrafts.filter((d) => d.include).length} notes` : "Keep"} <kbd>↵</kbd>
                  </Button>
                </footer>
              </article>
            </div>
          )}
          {layout === "cards" && next.length > 0 && <p className="review-next">Next: {next.map((item) => itemTitle(item, drafts(item))).join(" · ")}</p>}
          {layout === "cards" && waitingPanel}
          {layout === "cards" && <Sorting captures={sorting} />}
        </div>
      </div>
      {toast && (
        <div className="toast" role="status">
          <span className="grow truncate">{toast}</span>
          <button type="button" onClick={undo}>
            Undo <kbd>⌘Z</kbd>
          </button>
        </div>
      )}
    </section>
  );
}

/** Second line of a row: what Keep would create (the project is already the group header). */
function rowMeta(item: Item, drafts: ProposalDraft[] | undefined): string {
  if (item.kind === "failed") return item.capture.error ?? "Couldn't sort this capture";
  if (item.kind === "code") return [noteTypeLabel[item.draft.type], item.draft.source.path ?? formatSource(item.draft.source) ?? "from code"].join(" · ");
  if (drafts && drafts.length > 1) return `Splits into ${drafts.length} notes: ${drafts.map((d) => noteTypeLabel[d.type]).join(", ")}`;
  const first = drafts?.[0];
  return first ? [noteTypeLabel[first.type], ...first.tags.slice(0, 3).map((t) => `#${t}`)].join(" · ") : "";
}

function CaptureSuggestion({
  capture,
  drafts,
  editing,
  titles,
  projects,
  addProject,
  busy,
  createProject,
  onError,
  onChange,
}: {
  capture: CaptureRow;
  drafts: ProposalDraft[];
  editing: boolean;
  titles: Map<string, string>;
  projects: Parameters<typeof DraftEditor>[0]["projects"];
  addProject: Parameters<typeof DraftEditor>[0]["addProject"];
  busy: Busy;
  createProject: (suggestedKey: string, key: string, title: string) => Promise<void>;
  onError: (error: unknown) => void;
  onChange: (drafts: ProposalDraft[]) => void;
}) {
  const said = capture.transcript ?? capture.raw_text ?? "";
  const update = (index: number, patch: Partial<ProposalDraft>) => onChange(drafts.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  const verb = capture.kind === "audio" ? "You said" : "You wrote";
  return (
    <>
      <p className="review-origin">
        <Icon name={capture.kind === "audio" ? "mic" : (SOURCE_ICON[capture.source] ?? "mac")} />
        {verb} {capture.source === "mac" ? "on your Mac" : `via ${sourceLabel(capture.source)}`} · {timeAgo(capture.created_at)}
      </p>
      {said && <blockquote className="review-quote">{said}</blockquote>}
      {drafts.length > 1 && <p className="review-split">Cortex split this into {drafts.length} notes. Untick any you don't want.</p>}
      {suggestedProjects(drafts).map((project) => (
        <NewProjectBanner
          key={project.key}
          project={project}
          busy={busy}
          onCreate={(key, title) => createProject(project.key, key, title)}
          onError={onError}
        />
      ))}
      {drafts.map((draft, i) =>
        editing ? (
          <DraftEditor key={i} draft={draft} multiple={drafts.length > 1} projects={projects} addProject={addProject} titles={titles} onChange={(patch) => update(i, patch)} />
        ) : (
          <div key={i} className={`suggestion${drafts.length > 1 ? " boxed" : ""}${draft.include ? "" : " excluded"}`}>
            {drafts.length > 1 && (
              <label className="suggestion-head">
                <input type="checkbox" checked={draft.include} onChange={(e) => update(i, { include: e.target.checked })} />
                <span className="grow">
                  Note {i + 1} of {drafts.length}
                </span>
                {!draft.include && <span>skipped</span>}
              </label>
            )}
            {/* Fix what the AI guessed right here: type, project and tags are editable in place. */}
            <div className="suggestion-props editable">
              <span className="prop">
                <i className="prop-key">type</i>
                <Dropdown
                  className="prop-edit"
                  title="Change type"
                  value={draft.type}
                  options={NoteTypeSchema.options.map((type: NoteType) => ({ value: type, label: noteTypeLabel[type] }))}
                  onChange={(type) => update(i, { type })}
                />
              </span>
              <span className="prop">
                <i className="prop-key">project</i>
                <ProjectSelect className="prop-edit" value={draft.project_key} projects={projects} onAdd={addProject} onChange={(project_key) => update(i, { project_key, new_project: null })} />
              </span>
              <span className="prop prop-tags">
                <i className="prop-key">tags</i>
                <TagInput tags={draft.tags} onChange={(tags) => update(i, { tags })} />
              </span>
            </div>
            <h2 className="suggestion-title">{draft.title}</h2>
            {draft.summary && <p className="suggestion-summary">{draft.summary}</p>}
            {draft.body_md && (
              <div className="suggestion-body">
                <Markdown text={draft.body_md} />
              </div>
            )}
            {draft.links.length > 0 && (
              <div className="suggestion-links">
                <Icon name="link" />
                Connects to
                {draft.links.map((link, j) => (
                  <button
                    key={`${link.note_id}:${link.kind}`}
                    type="button"
                    className={`link-pill${link.enabled ? "" : " off"}`}
                    title={`${linkKindLabel(link.kind)}${link.reason ? ` — ${link.reason}` : ""}. Click to ${link.enabled ? "skip" : "keep"} this link.`}
                    onClick={() => update(i, { links: draft.links.map((l, k) => (k === j ? { ...l, enabled: !l.enabled } : l)) })}
                  >
                    {titles.get(link.note_id) ?? link.note_id.slice(0, 8)}
                  </button>
                ))}
              </div>
            )}
            {draft.include && validateDraft(draft).length > 0 && <ErrorText>{validateDraft(draft).join("; ")} — press E to fix.</ErrorText>}
          </div>
        ),
      )}
    </>
  );
}

/** Triage thinks these notes belong to a project that doesn't exist yet; without a click they stay in "No project". */
function NewProjectBanner({
  project,
  busy,
  onCreate,
  onError,
}: {
  project: ReturnType<typeof suggestedProjects>[number];
  busy: Busy;
  onCreate: (key: string, title: string) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <div className="review-new-project">
        <span className="grow">
          New project: <b>{project.title}</b> · <code>{project.key}</code> · {plural(project.count, "note")}
        </span>
        <Button disabled={busy !== null} onClick={() => setEditing(true)}>
          Edit…
        </Button>
        <Button variant="primary" busy={busy === "project"} disabled={busy !== null} onClick={() => void onCreate(project.key, project.title).catch(onError)}>
          Create project
        </Button>
      </div>
      {editing && <AddProjectModal initial={project} onClose={() => setEditing(false)} onAdd={onCreate} />}
    </>
  );
}

function CodeSuggestion({ draft }: { draft: HarvestDraft }) {
  const { projectName } = useWorkspace();
  const source = formatSource(draft.source);
  return (
    <>
      <p className="review-origin">
        <Icon name="code" />
        Found in your code · {timeAgo(draft.updated_at)}
      </p>
      {source && <p className="review-source">{source}</p>}
      <div className="suggestion">
        <div className="suggestion-props">
          <span className="prop">
            <i className="prop-key">type</i>
            {noteTypeLabel[draft.type]}
          </span>
          <span className="prop">
            <i className="prop-key">project</i>
            <span className="dot" style={{ background: projectColor(draft.project_key) }} />
            {projectName(draft.project_key)}
          </span>
        </div>
        <h2 className="suggestion-title">{draft.title}</h2>
        {draft.summary && <p className="suggestion-summary">{draft.summary}</p>}
        {draft.body_md && (
          <div className="suggestion-body">
            <Markdown text={draft.body_md} />
          </div>
        )}
      </div>
    </>
  );
}

/** Captures still being sorted: nothing to decide yet, so a quiet line pinned under the list. */
function Sorting({ captures }: { captures: CaptureRow[] }) {
  if (captures.length === 0) return null;
  return (
    <p className="review-sorting">
      <span className="sync-dot" /> Sorting {plural(captures.length, "capture")}…
    </p>
  );
}

const DECISION_LABEL: Record<MacReviewJob["decision"]["kind"], string> = { accept: "Keep", discard: "Dismiss", requeue: "Try again" };

/** Decisions saved on this Mac while the server was unreachable; they go out on their own when it answers. */
function WaitingForServer({ jobs, onRetry, onDrop }: { jobs: MacReviewJob[]; onRetry(id: string): void; onDrop(id: string): void }) {
  if (jobs.length === 0) return null;
  const refused = jobs.filter((job) => job.error !== null).length;
  const waiting = jobs.length - refused;
  return (
    <details className="review-waiting" open={refused > 0}>
      <summary>
        <span className="sync-dot" />
        {[waiting > 0 && `${plural(waiting, "decision")} waiting for the server`, refused > 0 && `${refused} not saved`].filter(Boolean).join(" · ")}
      </summary>
      <ul>
        {jobs.map((job) => (
          <li key={job.captureId}>
            <span className="grow">
              <b>{DECISION_LABEL[job.decision.kind]}</b> <span className="truncate">{job.title}</span>
              {job.error && <small className="review-waiting-error">{job.error}</small>}
            </span>
            {job.error && (
              <button type="button" onClick={() => onRetry(job.captureId)}>
                Retry
              </button>
            )}
            <button type="button" onClick={() => onDrop(job.captureId)} title="Forget this decision; the capture comes back to Review">
              Undo
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function FailedCapture({ capture }: { capture: CaptureRow }) {
  const said = capture.transcript ?? capture.raw_text ?? "";
  return (
    <>
      <p className="review-origin">
        <Icon name={capture.kind === "audio" ? "mic" : (SOURCE_ICON[capture.source] ?? "mac")} />
        {capture.kind === "audio" ? "You said" : "You wrote"} {capture.source === "mac" ? "on your Mac" : `via ${sourceLabel(capture.source)}`} · {timeAgo(capture.created_at)}
      </p>
      {said && <blockquote className="review-quote">{said}</blockquote>}
      <div className="review-failed">
        <Icon name="alert" />
        <div>
          <b>Cortex couldn't sort this capture</b>
          <p>{capture.error ?? "Unknown error."} Try again, or dismiss it if you don't need it.</p>
        </div>
      </div>
    </>
  );
}
