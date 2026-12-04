import { autocompletion, completionKeymap, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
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
}

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "14px", backgroundColor: "var(--surface)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-content": { padding: "12px 0" },
  ".cm-gutters": { display: "none" },
  "&.cm-focused": { outline: "none" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { background: "var(--accent)", color: "var(--accent-text)" },
});

/** CodeMirror 6 markdown editor with `[[` wikilink completion over the user's notes. */
export function MarkdownEditor({ value, onChange, targets, project, noteId, onSave }: Props) {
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
          placeholder("Markdown… [[ — ссылка на заметку"),
          autocompletion({ override: [wikilinks], activateOnTyping: true, icons: false }),
          keymap.of([
            { key: "Mod-s", preventDefault: true, run: () => (latest.current.onSave?.(), true) },
            ...completionKeymap,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          // Files dropped on the editor go to the attachment handler, not into the text.
          EditorView.domEventHandlers({ drop: (event) => (event.dataTransfer?.files.length ?? 0) > 0 }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString());
          }),
          oneDark,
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

  return <div className="cm-host" ref={host} />;
}
