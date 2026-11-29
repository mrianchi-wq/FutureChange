import { FormEvent, useEffect, useState } from "react";
import ApplicantAutomation from "./ApplicantAutomation";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

type OwnerUser = { id: string; email: string; displayName: string; role: string };

async function apiRequest(path: string, body?: Record<string, string>) {
  const response = await fetch(`${API_BASE}${path}`, {
    method: body !== undefined ? "POST" : "GET",
    credentials: "include",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined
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
  const [setupPassword, setSetupPassword] = useState("");
  const [verifyPin, setVerifyPin] = useState("");
  const [grantScope, setGrantScope] = useState("platform.settings.manage");
  const [grantIssued, setGrantIssued] = useState(false);
  const [message, setMessage] = useState("Sign in with your Master Owner account to configure your Security PIN.");
  const [busy, setBusy] = useState(false);
  const [pinCreated, setPinCreated] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest("/auth/me").then(async ({ response, data }) => {
      if (active && response.ok && data?.user) {
        setOwner(data.user as OwnerUser);
        if (data.user.role === "master_owner") {
          const status = await apiRequest("/auth/owner/security-pin/status");
          if (active && status.response.ok) setPinCreated(Boolean(status.data?.configured));
          setMessage("Master Owner session recognized.");
        } else {
          setMessage("Applicant session recognized.");
        }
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
      if (!session.response.ok || !session.data?.user) throw new Error("Your session could not be verified.");
      setOwner(session.data.user as OwnerUser);
      if (session.data.user.role === "master_owner") {
        const status = await apiRequest("/auth/owner/security-pin/status");
        setPinCreated(Boolean(status.data?.configured));
        setMessage(status.data?.configured ? "Security PIN is already configured. Verify it when a sensitive action requires approval." : "Identity verified. Create a 6–12 digit Security PIN below.");
      } else {
        setMessage("Signed in. Configure your applicant job-application preferences below.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to sign in. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function createPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6,12}$/.test(pin) || pin !== confirmPin) {
      setMessage("Enter matching PINs containing 6–12 digits.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { response, data } = await apiRequest("/auth/owner/security-pin/setup", { pin, confirmPin, password: setupPassword });
      if (!response.ok) throw new Error(data?.error ?? "PIN setup failed.");
      setPin("");
      setConfirmPin("");
      setSetupPassword("");
      setPinCreated(true);
      setMessage("Your Master Owner Security PIN has been created. Keep it private.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "PIN setup failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyOwnerPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6,12}$/.test(verifyPin)) {
      setMessage("Enter a PIN containing 6–12 digits.");
      return;
    }
    setBusy(true);
    setMessage("");
    setGrantIssued(false);
    try {
      const { response, data } = await apiRequest("/auth/owner/security-pin/verify", { pin: verifyPin, scope: grantScope });
      setVerifyPin("");
      if (!response.ok) throw new Error(data?.error ?? "PIN verification failed.");
      setGrantIssued(true);
      setMessage("PIN verified. A single-use authorization for " + data.scope + " is available for five minutes.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "PIN verification failed.");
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
      setSetupPassword("");
      setPassword("");
      setVerifyPin("");
      setGrantIssued(false);
      setPinCreated(false);
      setMessage("Signed out.");
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <nav className="nav">
        <div className="brand"><span className="mark">F</span> FUTURECHANGE</div>
        <span className="nav-note">{owner?.role === "master_owner" ? "MASTER OWNER SECURITY" : "AI CAREER ASSISTANT"}</span>
      </nav>
      <section className="security-panel">
        <p className="eyebrow">{owner?.role === "master_owner" ? "PRIVATE ADMINISTRATION" : "YOUR CAREER WORKSPACE"}</p>
        <h1>{owner?.role === "master_owner" ? <>Master Owner<br /><em>Security PIN</em></> : <>FutureChange<br /><em>AI Career Assistant</em></>}</h1>
        <p className="intro">
          {owner?.role === "master_owner"
            ? "Configure a separate security PIN for your FutureChange Master Owner account. Your PIN is sent only to the authenticated API and is never written into this interface's storage."
            : "Sign in to manage your job-search preferences and advance permission for AI-assisted applications."}
        </p>
        {!owner ? (
          <form className="security-form" onSubmit={signIn}>
            <label htmlFor="owner-email">Email address</label>
            <input id="owner-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
            <label htmlFor="owner-password">Password</label>
            <input id="owner-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
            <button type="submit" disabled={busy}>{busy ? "Checking…" : "Sign in securely"}</button>
          </form>
        ) : (
          owner.role === "master_owner" ? <div className="owner-session">
            <p className="session-note">Signed in as {owner.email}</p>
            {pinCreated ? (
              <>
                <p className="success-note">Security PIN is configured. Your PIN cannot be displayed again.</p>
                <form className="security-form" onSubmit={verifyOwnerPin}>
                  <label htmlFor="owner-pin-verify">Verify PIN for a sensitive action</label>
                  <input id="owner-pin-verify" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} autoComplete="current-password" required value={verifyPin} onChange={e => setVerifyPin(e.target.value)} />
                  <label htmlFor="owner-grant-scope">Authorization purpose</label>
                  <select id="owner-grant-scope" value={grantScope} onChange={e => { setGrantScope(e.target.value); setGrantIssued(false); }}>
                    <option value="owner.security.manage">Owner security management</option>
                    <option value="platform.settings.manage">Platform settings</option>
                    <option value="accounts.manage">Account administration</option>
                    <option value="organizations.manage">Organization administration</option>
                    <option value="monitoring.manage">Monitoring administration</option>
                    <option value="billing.manage">Billing administration</option>
                    <option value="data_access.manage">Data access administration</option>
                  </select>
                  <button type="submit" disabled={busy}>{busy ? "Verifying…" : "Verify Security PIN"}</button>
                </form>
                {grantIssued && <p className="success-note">A short-lived authorization cookie has been issued. It is single-use and limited to the selected purpose. Protected action endpoints still need to be connected to the backend grant checker.</p>}
              </>
            ) : (
              <form className="security-form" onSubmit={createPin}>
                <label htmlFor="owner-pin">Create Security PIN (6–12 digits)</label>
                <input id="owner-pin" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} autoComplete="new-password" required value={pin} onChange={e => setPin(e.target.value)} />
                <label htmlFor="owner-pin-confirm">Confirm Security PIN</label>
                <input id="owner-pin-confirm" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} autoComplete="new-password" required value={confirmPin} onChange={e => setConfirmPin(e.target.value)} />
                <label htmlFor="owner-setup-password">Re-enter Master Owner password</label>
                <input id="owner-setup-password" type="password" autoComplete="current-password" minLength={12} maxLength={128} required value={setupPassword} onChange={e => setSetupPassword(e.target.value)} />
                <button type="submit" disabled={busy}>{busy ? "Securing…" : "Create Master Owner PIN"}</button>
              </form>
            )}
            <ApplicantAutomation />
            <button type="button" className="secondary" onClick={signOut} disabled={busy}>Sign out</button>
          </div> : <div className="applicant-session">
            <p className="session-note">Signed in as {owner.email}</p>
            <ApplicantAutomation />
            <button type="button" className="secondary" onClick={signOut} disabled={busy}>Sign out</button>
          </div>
        )}
        <p className="status-note" role="status">{message}</p>
        {owner?.role === "master_owner" && <p className="notice">Never share your password or PIN in chat, email, screenshots or source code. The authorization grant is not yet wired into production Owner operations; those endpoints must call the backend grant checker before performing sensitive actions.</p>}
      </section>
      <footer>FUTURECHANGE <span>·</span> SECURITY FOUNDATION <span>·</span> DEVELOPMENT PREVIEW</footer>
    </main>
  );
}
