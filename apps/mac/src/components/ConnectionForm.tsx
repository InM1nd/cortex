import { useState } from "react";
import { normalizeConnection, type ConnectionConfig } from "../lib/config.ts";
import { Button, ErrorText } from "./ui.tsx";

export function ConnectionForm({ initial, onSave }: { initial: ConnectionConfig | null; onSave: (config: ConnectionConfig) => void }) {
  const [url, setUrl] = useState(initial?.url ?? "");
  const [anonKey, setAnonKey] = useState(initial?.anonKey ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        const result = normalizeConnection({ url, anonKey });
        if (typeof result === "string") {
          setError(result);
          return;
        }
        setError(null);
        setSaved(true);
        onSave(result);
      }}
    >
      <label className="field">
        <span>Supabase URL</span>
        <input className="input" value={url} onChange={(e) => (setUrl(e.target.value), setSaved(false))} placeholder="https://cortex.example.ts.net:8443" spellCheck={false} />
      </label>
      <label className="field">
        <span>Anon key</span>
        <input className="input mono" value={anonKey} onChange={(e) => (setAnonKey(e.target.value), setSaved(false))} placeholder="eyJ…" spellCheck={false} />
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <Button type="submit" variant="secondary">
          Сохранить подключение
        </Button>
        {saved && <span className="muted small">Сохранено</span>}
      </div>
    </form>
  );
}
