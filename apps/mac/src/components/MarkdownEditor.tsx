import { autocompletion, completionKeymap, startCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type ChangeSpec } from "@codemirror/state";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { useEffect, useRef } from "react";
import { findWikilinkQuery, rankWikilinkTargets, wikilinkEdit, type WikiTarget } from "../lib/wikilinks.ts";

interface Props {
  value: string;
  onChange: (value: string) => void;
  targets: readonly WikiTarget[];
  project: string | null;
  noteId: string | null;
  onSave?: () => void;
  /** Move the cursor to this line and scroll it to the top; `nonce` makes repeated jumps fire. */
  jump?: { line: number; nonce: number } | null;
}

// Chrome follows the app tokens; token colors come from One Dark (see `highlight`).
const theme = EditorView.theme(
  {
    "&": { height: "100%", fontSize: "var(--editor-size)", color: "var(--text)", backgroundColor: "transparent" },
    ".cm-scroller": { fontFamily: "var(--editor-font)", lineHeight: "1.7" },
    ".cm-content": { padding: "4px 0 40px", caretColor: "var(--accent)" },
    ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--selection) !important" },
    ".cm-activeLine": { backgroundColor: "transparent" },
    ".cm-gutters": { display: "none" },
    ".cm-placeholder": { color: "var(--faint)" },
    "&.cm-focused": { outline: "none" },
    ".cm-tooltip": { backgroundColor: "var(--overlay)", border: "1px solid var(--input)", borderRadius: "8px", overflow: "hidden" },
    ".cm-tooltip-autocomplete ul li": { padding: "4px 10px", fontFamily: "var(--sans)" },
    ".cm-tooltip-autocomplete ul li[aria-selected]": { background: "var(--row-active)", color: "var(--text)" },
    ".cm-completionDetail": { color: "var(--faint)", fontStyle: "normal", marginLeft: "8px" },
  },
  { dark: true },
);

// One Dark token colors behind CSS variables, so the light Desk skin can repaint them (`--hl-*`).
const ONE_DARK: Record<string, string> = {
  "#e5c07b": "chalky",
  "#e06c75": "coral",
  "#56b6c2": "cyan",
  "#ffffff": "invalid",
  "#abb2bf": "ivory",
  "#7d8799": "stone",
  "#61afef": "malibu",
  "#98c379": "sage",
  "#d19a66": "whiskey",
  "#c678dd": "violet",
};
const highlight = HighlightStyle.define(
  oneDarkHighlightStyle.specs.map((spec) => {
    const name = typeof spec.color === "string" ? ONE_DARK[spec.color.toLowerCase()] : undefined;
    return name ? { ...spec, color: `var(--hl-${name}, ${spec.color})` } : spec;
  }),
);

/** Wraps each selection in `before`/`after`, or unwraps it when it's already wrapped. */
function wrap(view: EditorView, before: string, after = before): boolean {
  view.dispatch(
    view.state.changeByRange((range) => {
      const text = view.state.sliceDoc(range.from, range.to);
      const outer = view.state.sliceDoc(range.from - before.length, range.to + after.length);
      if (outer.startsWith(before) && outer.endsWith(after) && outer.length >= before.length + after.length) {
        return {
          changes: [
            { from: range.from - before.length, to: range.from },
            { from: range.to, to: range.to + after.length },
          ],
          range: EditorSelection.range(range.from - before.length, range.to - before.length),
        };
      }
      return { changes: { from: range.from, to: range.to, insert: before + text + after }, range: EditorSelection.range(range.from + before.length, range.to + before.length) };
    }),
  );
  view.focus();
  return true;
}

/** Toggles a line prefix ("## ", "- ", "> "…) on every selected line; other list/heading prefixes are replaced. */
function prefixLines(view: EditorView, prefix: string): boolean {
  const { state } = view;
  const lines = new Set<number>();
  for (const range of state.selection.ranges) for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) lines.add(n);
  const all = [...lines].map((n) => state.doc.line(n));
  const remove = all.every((line) => line.text.startsWith(prefix));
  const changes: ChangeSpec[] = all.map((line) => {
    const existing = /^(#{1,6} |- \[[ x]\] |[-*] |\d+\. |> )/.exec(line.text)?.[0] ?? "";
    return { from: line.from, to: line.from + existing.length, insert: remove ? "" : prefix };
  });
  view.dispatch({ changes });
  view.focus();
  return true;
}

const TOOLS: { label: string; title: string; run: (view: EditorView) => void }[] = [
  { label: "H", title: "Heading", run: (v) => prefixLines(v, "## ") },
  { label: "B", title: "Bold (⌘B)", run: (v) => wrap(v, "**") },
  { label: "I", title: "Italic (⌘I)", run: (v) => wrap(v, "_") },
  { label: "</>", title: "Inline code", run: (v) => wrap(v, "`") },
  { label: "•", title: "Bulleted list", run: (v) => prefixLines(v, "- ") },
  { label: "1.", title: "Numbered list", run: (v) => prefixLines(v, "1. ") },
  { label: "☐", title: "Checklist", run: (v) => prefixLines(v, "- [ ] ") },
  { label: "❝", title: "Quote", run: (v) => prefixLines(v, "> ") },
  { label: "{ }", title: "Code block", run: (v) => wrap(v, "\n```\n", "\n```\n") },
  {
    label: "[[ ]]",
    title: "Link another note",
    run: (v) => {
      const head = v.state.selection.main.head;
      v.dispatch({ changes: { from: head, insert: "[[" }, selection: { anchor: head + 2 } });
      v.focus();
      startCompletion(v);
    },
  },
];

/** CodeMirror 6 markdown editor with `[[` wikilink completion over the user's notes. */
export function MarkdownEditor({ value, onChange, targets, project, noteId, onSave, jump }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // The editor is created once; callbacks read the latest props through this ref.
  const latest = useRef({ onChange, targets, project, noteId, onSave });
  latest.current = { onChange, targets, project, noteId, onSave };

  useEffect(() => {
    if (!host.current) return;
    const wikilinks = (ctx: CompletionContext): CompletionResult | null => {
      const query = findWikilinkQuery(ctx.state.doc.toString(), ctx.pos);
      if (!query) return null;
      const { targets: all, project: currentProject, noteId: selfId } = latest.current;
      const ranked = rankWikilinkTargets(query.query, all, { project: currentProject, excludeId: selfId });
      return {
        from: query.from + 2,
        to: ctx.pos,
        filter: false,
        options: ranked.map((target) => ({
          label: target.title,
          detail: target.slug,
          type: "text",
          apply: (editor: EditorView) => {
            const head = editor.state.selection.main.head;
            const fresh = findWikilinkQuery(editor.state.doc.toString(), head) ?? query;
            const edit = wikilinkEdit(fresh, target);
            editor.dispatch({ changes: edit, selection: { anchor: edit.from + edit.insert.length }, userEvent: "input.complete" });
          },
        })),
      };
    };

    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          markdown(),
          EditorView.lineWrapping,
          placeholder("Write in Markdown…  Type [[ to link a note"),
          autocompletion({ override: [wikilinks], activateOnTyping: true, icons: false }),
          keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => (latest.current.onSave?.(), true) },
            { key: "Mod-b", preventDefault: true, run: (v) => wrap(v, "**") },
            { key: "Mod-i", preventDefault: true, run: (v) => wrap(v, "_") },
            ...completionKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          // Files dropped on the editor go to the attachment handler, not into the text.
          EditorView.domEventHandlers({ drop: (event) => (event.dataTransfer?.files.length ?? 0) > 0 }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString());
          }),
          syntaxHighlighting(highlight),
          theme,
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // Created once per mount; `value` changes are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !jump) return;
    const line = editor.state.doc.line(Math.min(Math.max(jump.line, 1), editor.state.doc.lines));
    editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: 8 }) });
    editor.focus();
  }, [jump]);

  return (
    <div className="md-editor">
      <div className="md-toolbar" role="toolbar" aria-label="Formatting">
        {TOOLS.map((tool) => (
          <button
            key={tool.title}
            type="button"
            title={tool.title}
            // Keep the editor's selection: act on mousedown, before focus moves.
            onMouseDown={(event) => {
              event.preventDefault();
              if (view.current) tool.run(view.current);
            }}
            // Keyboard activation (Enter/Space) arrives as a click with detail 0.
            onClick={(event) => {
              if (event.detail === 0 && view.current) tool.run(view.current);
            }}
          >
            {tool.label}
          </button>
        ))}
      </div>
      <div className="cm-host" ref={host} />
    </div>
  );
}
