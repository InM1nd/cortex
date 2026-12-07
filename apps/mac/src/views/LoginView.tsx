import { useState } from "react";
import { ConnectionForm } from "../components/ConnectionForm.tsx";
import { Button, ErrorText } from "../components/ui.tsx";
import { sendEmailOtp, signInWithPassword, verifyEmailOtp } from "../lib/auth.ts";
import { errorMessage } from "../lib/outbox.ts";
import { currentShortcut, prettyShortcut } from "../lib/shortcut.ts";
import { useApp } from "../state/app.tsx";

export function LoginView() {
  const { config, client, setConnection, access, online } = useApp();
  const [mode, setMode] = useState<"password" | "otp">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showConnection, setShowConnection] = useState(config === null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login" data-tauri-drag-region>
      <div className="login-card">
        <h1>Cortex</h1>
        <p className="muted">Your second brain: capture, triage, notes.</p>
        {access.mode === "offline" && (
          <div className="banner info">
            {online ? "Your session expired." : "You're offline."} Quick Capture ({prettyShortcut(currentShortcut())}) still works — captures sync after you sign in.
          </div>
        )}

        {client ? (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (mode === "password") void run(() => signInWithPassword(client, email, password));
              else if (!otpSent) void run(async () => (await sendEmailOtp(client, email), setOtpSent(true)));
              else void run(() => verifyEmailOtp(client, email, code));
            }}
          >
            <label className="field">
              <span>Email</span>
              <input className="input" type="email" autoFocus autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            {mode === "password" ? (
              <label className="field">
                <span>Password</span>
                <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
            ) : (
              otpSent && (
                <label className="field">
                  <span>Code from email</span>
                  <input className="input mono" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
                </label>
              )
            )}
            {mode === "otp" && otpSent && <p className="muted small">We sent a code to {email.trim()}.</p>}
            <ErrorText>{error}</ErrorText>
            <Button type="submit" variant="primary" busy={busy} disabled={!email.trim()}>
              {mode === "password" ? "Sign In" : otpSent ? "Verify Code" : "Send Code"}
            </Button>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setMode(mode === "password" ? "otp" : "password");
                setOtpSent(false);
                setError(null);
              }}
            >
              {mode === "password" ? "Sign in with an email code instead" : "Sign in with a password instead"}
            </button>
          </form>
        ) : (
          <p className="muted">Enter the server URL and anon key under Connection to sign in.</p>
        )}

        <details open={showConnection} onToggle={(e) => setShowConnection(e.currentTarget.open)} className="connection">
          <summary>Connection</summary>
          <ConnectionForm initial={config} onSave={setConnection} />
        </details>
      </div>
    </div>
  );
}
