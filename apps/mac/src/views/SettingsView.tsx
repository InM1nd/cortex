import { TriageEffortSchema, TriageProviderSchema, type TablesUpdate } from "@cortex/core";
import { useEffect, useState } from "react";
import { ConnectionForm } from "../components/ConnectionForm.tsx";
import { Button, ErrorText } from "../components/ui.tsx";
import { MODEL_PRESETS, RETENTION, effortLabel, formatDate } from "../labels.ts";
import { fetchSettings, updateSettings, type SettingsRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { acceleratorFromEvent, currentShortcut, prettyShortcut, saveShortcut } from "../lib/shortcut.ts";
import { DEFAULT_SHORTCUT, autostart, confirmAction, isTauri, updateGlobalShortcut } from "../lib/tauriBridge.ts";
import { downloadPercent, updater, useUpdater } from "../lib/updater.ts";
import { useApp, useClient } from "../state/app.tsx";

export function SettingsView() {
  return (
    <section className="view settings">
      <header className="view-head">
        <h1>Настройки</h1>
      </header>
      <HotkeySection />
      <TriageSection />
      <OutboxSection />
      <UpdateSection />
      <ConnectionSection />
    </section>
  );
}

function HotkeySection() {
  const [shortcut, setShortcut] = useState(currentShortcut);
  const [recording, setRecording] = useState(false);
  const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    autostart.isEnabled().then(setLaunchAtLogin, () => setLaunchAtLogin(false));
  }, []);

  const apply = async (next: string) => {
    setError(null);
    setSaved(false);
    try {
      await updateGlobalShortcut(next);
      saveShortcut(next);
      setShortcut(next);
      setSaved(true);
    } catch (e) {
      setError(`Не удалось назначить ${prettyShortcut(next)}: ${errorMessage(e)}`);
    }
  };

  return (
    <article className="card stack">
      <h2>Быстрый захват</h2>
      <div className="row">
        <span>Горячая клавиша:</span>
        <button
          type="button"
          className={`hotkey${recording ? " recording" : ""}`}
          onClick={() => setRecording(true)}
          onBlur={() => setRecording(false)}
          onKeyDown={(event) => {
            if (!recording) return;
            event.preventDefault();
            if (event.key === "Escape") {
              setRecording(false);
              return;
            }
            const accelerator = acceleratorFromEvent(event.nativeEvent);
            if (accelerator) {
              setRecording(false);
              void apply(accelerator);
            }
          }}
        >
          {recording ? "Нажмите сочетание…" : prettyShortcut(shortcut)}
        </button>
        <span className="muted small mono">{shortcut}</span>
        {shortcut !== DEFAULT_SHORTCUT && <Button variant="ghost" onClick={() => void apply(DEFAULT_SHORTCUT)}>Сбросить</Button>}
        {saved && <span className="muted small">Сохранено</span>}
      </div>
      {!isTauri() && <p className="muted small">Горячая клавиша и автозапуск работают только в приложении.</p>}
      <ErrorText>{error}</ErrorText>
      <label className="check">
        <input
          type="checkbox"
          disabled={launchAtLogin === null || !isTauri()}
          checked={launchAtLogin === true}
          onChange={(e) => {
            const next = e.target.checked;
            autostart.set(next).then(
              () => setLaunchAtLogin(next),
              (err: unknown) => setError(errorMessage(err)),
            );
          }}
        />
        Запускать при входе в систему
      </label>
    </article>
  );
}

function TriageSection() {
  const client = useClient();
  const [settings, setSettings] = useState<SettingsRow | null>(null);
  const [customModel, setCustomModel] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSettings(client).then(
      (row) => {
        setSettings(row);
        if (row && !(MODEL_PRESETS as readonly string[]).includes(row.triage_model)) setCustomModel(row.triage_model);
      },
      (e: unknown) => setError(errorMessage(e)),
    );
  }, [client]);

  const update = async (patch: TablesUpdate<"settings">) => {
    if (!settings) return;
    const previous = settings;
    setSettings({ ...settings, ...patch });
    setError(null);
    try {
      await updateSettings(client, settings.owner_id, patch);
    } catch (e) {
      setSettings(previous);
      setError(errorMessage(e));
    }
  };

  return (
    <article className="card stack">
      <h2>Триаж</h2>
      {!settings ? (
        <p className="muted">{error ?? "Загрузка…"}</p>
      ) : (
        <>
          <div className="field">
            <span>Провайдер</span>
            <div className="chips">
              {TriageProviderSchema.options.map((provider) => (
                <button key={provider} type="button" className={`chip${settings.triage_provider === provider ? " active" : ""}`} onClick={() => void update({ triage_provider: provider })}>
                  {provider}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>Модель</span>
            <div className="chips">
              {MODEL_PRESETS.map((model) => (
                <button key={model} type="button" className={`chip mono${settings.triage_model === model ? " active" : ""}`} onClick={() => void update({ triage_model: model })}>
                  {model}
                </button>
              ))}
            </div>
            <div className="row">
              <input className="input mono" value={customModel} onChange={(e) => setCustomModel(e.target.value)} placeholder="Своя модель" spellCheck={false} />
              <Button disabled={!customModel.trim() || customModel.trim() === settings.triage_model} onClick={() => void update({ triage_model: customModel.trim() })}>
                Применить
              </Button>
            </div>
          </div>
          <div className="field">
            <span>Усилие</span>
            <div className="chips">
              {TriageEffortSchema.options.map((effort) => (
                <button key={effort} type="button" className={`chip${settings.triage_effort === effort ? " active" : ""}`} onClick={() => void update({ triage_effort: effort })}>
                  {effortLabel[effort]}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>Хранить аудио</span>
            <div className="chips">
              {RETENTION.map((option) => (
                <button
                  key={option.days}
                  type="button"
                  className={`chip${settings.audio_retention_days === option.days ? " active" : ""}`}
                  onClick={() => void update({ audio_retention_days: option.days })}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <ErrorText>{error}</ErrorText>
        </>
      )}
    </article>
  );
}

function OutboxSection() {
  const { outbox, engine, syncNow, online } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const failed = outbox.filter((item) => item.state === "failed").length;

  const run = async (label: string, action: () => Promise<string | null>) => {
    setBusy(label);
    try {
      setMessage(await action());
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className="card stack">
      <h2>Очередь отправки</h2>
      <p>
        {online ? "Онлайн" : "Офлайн"} · В очереди: {outbox.length - failed} · Ошибки: {failed}
      </p>
      {outbox.slice(0, 5).map((item) => (
        <p key={item.client_id} className="small muted">
          {item.kind === "audio" ? "Голос" : "Текст"} · {formatDate(item.created_at)}
          {item.attachments.length > 0 && ` · файлов: ${item.attachments.length}`}
          {item.last_error && ` — ${item.last_error} (попыток: ${item.attempts})`}
        </p>
      ))}
      <div className="row">
        <Button
          variant="primary"
          busy={busy === "sync"}
          disabled={outbox.length === 0}
          onClick={() =>
            void run("sync", async () => {
              const result = await syncNow();
              if (!result) return null;
              if (result.signedOut) return "Нет действующей сессии — войдите, чтобы отправить";
              return `Отправлено: ${result.synced}${result.interrupted ? " · прервано (нет сети?)" : ""}${result.foreign > 0 ? ` · другого аккаунта: ${result.foreign}` : ""}`;
            })
          }
        >
          Синхронизировать сейчас
        </Button>
        <Button
          busy={busy === "retry"}
          disabled={failed === 0 || !engine}
          onClick={() => void run("retry", async () => (await engine?.retryFailed(), await syncNow(), null))}
        >
          Повторить ошибки
        </Button>
        <Button
          variant="danger"
          busy={busy === "discard"}
          disabled={failed === 0 || !engine}
          onClick={() =>
            void run("discard", async () => {
              if (!engine || !(await confirmAction(`Удалить ${failed} неотправленных захватов?`, "Удалить"))) return null;
              return `Удалено: ${await engine.discardFailed()}`;
            })
          }
        >
          Удалить ошибки
        </Button>
      </div>
      {message && <p className="muted small">{message}</p>}
    </article>
  );
}

function ConnectionSection() {
  const { config, setConnection, session, signOut } = useApp();
  return (
    <article className="card stack">
      <h2>Подключение</h2>
      <ConnectionForm initial={config} onSave={setConnection} />
      <div className="row between">
        <span className="muted small">{session?.user.email ?? ""}</span>
        <Button
          variant="danger"
          onClick={() =>
            void confirmAction("Выйти из аккаунта? Быстрый захват будет недоступен до входа.", "Выйти").then((ok) => {
              if (ok) void signOut();
            })
          }
        >
          Выйти
        </Button>
      </div>
    </article>
  );
}

function UpdateSection() {
  const state = useUpdater();
  const percent = downloadPercent(state);
  return (
    <article className="card stack">
      <h2>Обновления</h2>
      {state.status === "unsupported" && <p className="muted">Обновления доступны только в собранном приложении.</p>}
      {state.status === "up-to-date" && <p>Установлена последняя версия ({state.currentVersion}).</p>}
      {state.status === "available" && (
        <>
          <p>
            Доступна версия <strong>{state.version}</strong> (сейчас {state.currentVersion})
            {state.date && <span className="muted"> · {formatDate(state.date)}</span>}
          </p>
          {state.notes && <pre className="release-notes">{state.notes}</pre>}
        </>
      )}
      {state.status === "downloading" && <p>Загрузка {state.version}{percent !== null ? `: ${percent}%` : "…"}</p>}
      {state.status === "restarting" && <p>Версия {state.version} установлена, перезапуск…</p>}
      {state.status === "error" && <ErrorText>{state.message}</ErrorText>}
      <div className="row">
        <Button busy={state.status === "checking"} disabled={state.status === "downloading" || state.status === "restarting"} onClick={() => void updater.check(true)}>
          Проверить обновления
        </Button>
        {state.status === "available" && (
          <Button variant="primary" onClick={() => void updater.install()}>
            Обновить и перезапустить
          </Button>
        )}
      </div>
      <p className="muted small">Пакеты подписаны (Ed25519) и проверяются перед установкой.</p>
    </article>
  );
}
