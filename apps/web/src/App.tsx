import { FormEvent, useEffect, useState } from "react";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

type OwnerUser = { id: string; email: string; displayName: string; role: string };

async function apiRequest(path: string, body?: Record<string, string>) {
  const response = await fetch(`${API_BASE}${path}`, {
    method: body ? "POST" : "GET",
    credentials: "include",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  return { response, data };
}

export default function App() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [owner, setOwner] = useState<OwnerUser | null>(null);
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [message, setMessage] = useState("Sign in with your Master Owner account to configure your Security PIN.");
  const [busy, setBusy] = useState(false);
  const [pinCreated, setPinCreated] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest("/auth/me").then(({ response, data }) => {
      if (active && response.ok && data?.user?.role === "master_owner") {
        setOwner(data.user as OwnerUser);
        setMessage("Master Owner session recognized. You can configure your Security PIN.");
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const { response, data } = await apiRequest("/auth/login", { email, password });
      setPassword("");
      if (!response.ok) throw new Error(data?.error ?? "Sign-in failed.");
      const session = await apiRequest("/auth/me");
      if (!session.response.ok || session.data?.user?.role !== "master_owner") {
        await apiRequest("/auth/logout", {});
        throw new Error("This security setup is available only to the Master Owner.");
      }
      setOwner(session.data.user as OwnerUser);
      setMessage("Identity verified. Create a 6–12 digit Security PIN below.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign in. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function createPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\\d{6,12}$/.test(pin) || pin !== confirmPin) {
      setMessage("Enter matching PINs containing 6–12 digits.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { response, data } = await apiRequest("/auth/owner/security-pin/setup", { pin, confirmPin });
      if (!response.ok) throw new Error(data?.error ?? "PIN setup failed.");
      setPin("");
      setConfirmPin("");
      setPinCreated(true);
      setMessage("Your Master Owner Security PIN has been created. Keep it private.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "PIN setup failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try { await apiRequest("/auth/logout", {}); } finally {
      setOwner(null);
      setPin("");
      setConfirmPin("");
      setPinCreated(false);
      setMessage("Signed out.");
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <nav className="nav">
        <div className="brand"><span className="mark">F</span> FUTURECHANGE</div>
        <span className="nav-note">MASTER OWNER SECURITY</span>
      </nav>
      <section className="security-panel">
        <p className="eyebrow">PRIVATE ADMINISTRATION</p>
        <h1>Master Owner<br /><em>Security PIN</em></h1>
        <p className="intro">
          Configure a separate security PIN for your FutureChange Master Owner account.
          Your PIN is sent only to the authenticated API and is never written into this interface's storage.
        </p>
        {!owner ? (
          <form className="security-form" onSubmit={signIn}>
            <label htmlFor="owner-email">Master Owner email</label>
            <input id="owner-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
            <label htmlFor="owner-password">Master Owner password</label>
            <input id="owner-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
            <button type="submit" disabled={busy}>{busy ? "Checking…" : "Sign in securely"}</button>
          </form>
        ) : (
          <div className="owner-session">
            <p className="session-note">Signed in as {owner.email}</p>
            {pinCreated ? (
              <p className="success-note">Security PIN setup completed. Your PIN cannot be displayed again.</p>
            ) : (
              <form className="security-form" onSubmit={createPin}>
                <label htmlFor="owner-pin">Create Security PIN (6–12 digits)</label>
                <input id="owner-pin" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} autoComplete="new-password" required value={pin} onChange={e => setPin(e.target.value)} />
                <label htmlFor="owner-pin-confirm">Confirm Security PIN</label>
                <input id="owner-pin-confirm" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} autoComplete="new-password" required value={confirmPin} onChange={e => setConfirmPin(e.target.value)} />
                <button type="submit" disabled={busy}>{busy ? "Securing…" : "Create Master Owner PIN"}</button>
              </form>
            )}
            <button type="button" className="secondary" onClick={signOut} disabled={busy}>Sign out</button>
          </div>
        )}
        <p className="status-note" role="status">{message}</p>
        <p className="notice">Never share your password or PIN in chat, email, screenshots or source code. This development setup screen does not yet make PIN verification a required approval for sensitive Owner actions.</p>
      </section>
      <footer>FUTURECHANGE <span>·</span> SECURITY FOUNDATION <span>·</span> DEVELOPMENT PREVIEW</footer>
    </main>
  );
}
