import { FormEvent, useEffect, useState } from "react";
import ApplicantAutomation from "./ApplicantAutomation";
import CareerProfile from "./CareerProfile";
import ThemeSettings from "./ThemeSettings";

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
  const [showOwnerSetup, setShowOwnerSetup] = useState(false);
  const [ownerDisplayName, setOwnerDisplayName] = useState("");
  const [ownerSetupToken, setOwnerSetupToken] = useState("");
  const [ownerSetupPassword, setOwnerSetupPassword] = useState("");
  const [ownerSetupConfirm, setOwnerSetupConfirm] = useState("");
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
  const [sessions, setSessions] = useState<Array<{ id: string; created_at: string; last_seen_at: string; expires_at: string; user_agent: string | null; current: boolean }>>([]);
  const [securityEvents, setSecurityEvents] = useState<Array<{ id: string; action: string; target_type: string | null; outcome: string; created_at: string }>>([]);
  const [changePin, setChangePin] = useState("");
  const [confirmChangePin, setConfirmChangePin] = useState("");
  const [changePinPassword, setChangePinPassword] = useState("");
  const [currentOwnerPassword, setCurrentOwnerPassword] = useState("");
  const [newOwnerPassword, setNewOwnerPassword] = useState("");
  const [confirmOwnerPassword, setConfirmOwnerPassword] = useState("");
  const [securityActionPin, setSecurityActionPin] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [recoveryReauthPassword, setRecoveryReauthPassword] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryNewPassword, setRecoveryNewPassword] = useState("");
  const [recoveryConfirmPassword, setRecoveryConfirmPassword] = useState("");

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

  async function setupMasterOwner(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ownerSetupPassword.length < 12 || ownerSetupPassword.length > 128 || ownerSetupPassword !== ownerSetupConfirm) {
      setMessage("Choose a 12–128 character password and confirm it exactly. You alone must create and control this password.");
      return;
    }
    if (ownerSetupToken.length < 32) {
      setMessage("Enter the private setup authorization configured by the server administrator.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { response, data } = await apiRequest("/auth/owner/setup", {
        email, password: ownerSetupPassword, displayName: ownerDisplayName, setupToken: ownerSetupToken
      });
      setOwnerSetupPassword("");
      setOwnerSetupConfirm("");
      setOwnerSetupToken("");
      if (!response.ok) throw new Error(data?.error ?? "Master Owner setup could not be completed.");
      const session = await apiRequest("/auth/me");
      if (!session.response.ok || !session.data?.user) throw new Error("Owner setup completed, but the new session could not be verified. Please sign in.");
      setOwner(session.data.user as OwnerUser);
      setPinCreated(false);
      setShowOwnerSetup(false);
      setMessage("Master Owner account created. Now create your separate Security PIN.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Master Owner setup failed.");
    } finally {
      setBusy(false);
    }
  }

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

  async function loadSessions() {
    setBusy(true);
    try {
      const { response, data } = await apiRequest("/auth/owner/security/sessions");
      if (!response.ok) throw new Error(data?.error ?? "Could not load sessions.");
      setSessions(data.sessions ?? []);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load sessions.");
    } finally { setBusy(false); }
  }

  async function authorizeOwnerSecurityAction() {
    if (!/^\d{6,12}$/.test(securityActionPin)) {
      throw new Error("Enter your 6–12 digit Security PIN before this sensitive action.");
    }
    const { response, data } = await apiRequest("/auth/owner/security-pin/verify", {
      pin: securityActionPin, scope: "owner.security.manage"
    });
    setSecurityActionPin("");
    if (!response.ok) throw new Error(data?.error ?? "Security PIN verification failed.");
    return data;
  }

  async function changeOwnerPin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d{6,12}$/.test(changePin) || changePin !== confirmChangePin) {
      setMessage("Enter matching new PINs containing 6–12 digits.");
      return;
    }
    setBusy(true);
    try {
      await authorizeOwnerSecurityAction();
      const { response, data } = await apiRequest("/auth/owner/security-pin/change", {
        pin: changePin, confirmPin: confirmChangePin, password: changePinPassword
      });
      if (!response.ok) throw new Error(data?.error ?? "PIN change failed.");
      setChangePin(""); setConfirmChangePin(""); setChangePinPassword("");
      setGrantIssued(false);
      setMessage("Security PIN changed. Existing unused Owner authorization grants were invalidated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "PIN change failed.");
    } finally { setBusy(false); }
  }

  async function changeOwnerPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newOwnerPassword !== confirmOwnerPassword || newOwnerPassword.length < 12) {
      setMessage("Enter matching new passwords containing at least 12 characters.");
      return;
    }
    setBusy(true);
    try {
      await authorizeOwnerSecurityAction();
      const { response, data } = await apiRequest("/auth/owner/password/change", {
        currentPassword: currentOwnerPassword,
        newPassword: newOwnerPassword,
        confirmPassword: confirmOwnerPassword
      });
      setCurrentOwnerPassword("");
      setNewOwnerPassword("");
      setConfirmOwnerPassword("");
      if (!response.ok) throw new Error(data?.error ?? "Password change failed.");
      setGrantIssued(false);
      setSecurityEvents([]);
      setSessions([]);
      setMessage("Master Owner password changed. All previous login sessions and authorization grants were revoked; this device received a new session.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Password change failed.");
    } finally { setBusy(false); }
  }

  async function regenerateOwnerRecoveryCodes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await authorizeOwnerSecurityAction();
      const { response, data } = await apiRequest("/auth/owner/recovery-codes/regenerate", {
        currentPassword: recoveryReauthPassword
      });
      setRecoveryReauthPassword("");
      if (!response.ok) throw new Error(data?.error ?? "Could not generate recovery codes.");
      setRecoveryCodes(data.recoveryCodes ?? []);
      setMessage("New one-time recovery codes generated. Store them offline now; they will not be shown again after leaving this screen.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not generate recovery codes.");
    } finally { setBusy(false); }
  }

  async function recoverOwnerPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (recoveryNewPassword !== recoveryConfirmPassword) {
      setMessage("The new password and confirmation must match.");
      return;
    }
    setBusy(true);
    try {
      const { response, data } = await apiRequest("/auth/owner/password/recover", {
        email: recoveryEmail,
        recoveryCode,
        newPassword: recoveryNewPassword,
        confirmPassword: recoveryConfirmPassword
      });
      setRecoveryCode("");
      setRecoveryNewPassword("");
      setRecoveryConfirmPassword("");
      if (!response.ok) throw new Error(data?.error ?? "Account recovery could not be completed.");
      const session = await apiRequest("/auth/me");
      if (!session.response.ok || !session.data?.user) throw new Error("Password was reset, but the new session could not be verified. Please sign in.");
      setOwner(session.data.user as OwnerUser);
      const status = await apiRequest("/auth/owner/security-pin/status");
      if (status.response.ok) setPinCreated(Boolean(status.data?.configured));
      setRecoveryCodes([]);
      setMessage("Master Owner password recovered. All previous sessions were revoked. This device is now signed in.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Account recovery could not be completed.");
    } finally { setBusy(false); }
  }

  async function revokeOwnerSession(sessionId: string) {
    setBusy(true);
    try {
      const verified = await apiRequest("/auth/owner/security-pin/verify", {
        pin: securityActionPin, scope: "owner.security.manage"
      });
      setSecurityActionPin("");
      if (!verified.response.ok) throw new Error(verified.data?.error ?? "PIN verification failed.");
      const result = await apiRequest("/auth/owner/security/sessions/" + sessionId + "/revoke", {});
      if (!result.response.ok) throw new Error(result.data?.error ?? "Session revocation failed.");
      setMessage("Selected session revoked.");
      await loadSessions();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Session revocation failed.");
    } finally { setBusy(false); }
  }

  async function loadSecurityAudit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const verified = await apiRequest("/auth/owner/security-pin/verify", {
        pin: securityActionPin, scope: "owner.security.manage"
      });
      setSecurityActionPin("");
      if (!verified.response.ok) throw new Error(verified.data?.error ?? "PIN verification failed.");
      const result = await apiRequest("/auth/owner/security/audit");
      if (!result.response.ok) throw new Error(result.data?.error ?? "Could not load security history.");
      setSecurityEvents(result.data.events ?? []);
      setMessage("Security history loaded.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load security history.");
    } finally { setBusy(false); }
  }

  async function signOut() {
    setBusy(true);
    try { await apiRequest("/auth/logout", {}); } finally {
      setOwner(null);
      setPin("");
      setConfirmPin("");
      setSetupPassword("");
      setPassword("");
      setOwnerSetupPassword("");
      setOwnerSetupConfirm("");
      setOwnerSetupToken("");
      setVerifyPin("");
      setSecurityActionPin("");
      setChangePin("");
      setConfirmChangePin("");
      setChangePinPassword("");
      setCurrentOwnerPassword("");
      setNewOwnerPassword("");
      setConfirmOwnerPassword("");
      setRecoveryCodes([]);
      setRecoveryReauthPassword("");
      setRecoveryCode("");
      setRecoveryNewPassword("");
      setRecoveryConfirmPassword("");
      setSessions([]);
      setSecurityEvents([]);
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
        <div className="nav-tools"><span className="nav-note">{owner?.role === "master_owner" ? "MASTER OWNER SECURITY" : "AI CAREER ASSISTANT"}</span><ThemeSettings /></div>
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
          <>
          {showOwnerSetup ? (
            <section className="security-tools">
              <h2>First-time Master Owner setup</h2>
              <p className="session-note">Create your own Master Owner credentials. Your password is hashed by the API and is never generated or stored by FutureChange's source code. The private setup authorization must already be configured on the server.</p>
              <form className="security-form" onSubmit={setupMasterOwner}>
                <label htmlFor="owner-setup-name">Your display name</label>
                <input id="owner-setup-name" required maxLength={100} value={ownerDisplayName} onChange={e => setOwnerDisplayName(e.target.value)} />
                <label htmlFor="owner-setup-email">Master Owner email</label>
                <input id="owner-setup-email" type="email" required value={email} onChange={e => setEmail(e.target.value)} />
                <label htmlFor="owner-setup-token">Private server setup authorization</label>
                <input id="owner-setup-token" type="password" autoComplete="off" minLength={32} required value={ownerSetupToken} onChange={e => setOwnerSetupToken(e.target.value)} />
                <label htmlFor="owner-setup-new-password">Create your Master Owner password (12–128 characters)</label>
                <input id="owner-setup-new-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={ownerSetupPassword} onChange={e => setOwnerSetupPassword(e.target.value)} />
                <label htmlFor="owner-setup-confirm-password">Confirm your password</label>
                <input id="owner-setup-confirm-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={ownerSetupConfirm} onChange={e => setOwnerSetupConfirm(e.target.value)} />
                <button type="submit" disabled={busy}>{busy ? "Creating secure account…" : "Create Master Owner account"}</button>
                <button type="button" className="secondary" onClick={() => setShowOwnerSetup(false)} disabled={busy}>Return to sign in</button>
              </form>
            </section>
          ) : (
            <>
          <form className="security-form" onSubmit={signIn}>
            <label htmlFor="owner-email">Email address</label>
            <input id="owner-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
            <label htmlFor="owner-password">Password</label>
            <input id="owner-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
            <button type="submit" disabled={busy}>{busy ? "Checking…" : "Sign in securely"}</button>
          </form>
          <section className="security-tools">
            <h2>Recover Master Owner Account</h2>
            <p className="session-note">Use one unused offline recovery code that you generated earlier. Recovery codes cannot be emailed or retrieved by support.</p>
            <form className="security-form" onSubmit={recoverOwnerPassword}>
              <label htmlFor="recovery-owner-email">Master Owner email</label>
              <input id="recovery-owner-email" type="email" required value={recoveryEmail} onChange={e => setRecoveryEmail(e.target.value)} />
              <label htmlFor="recovery-owner-code">One-time recovery code</label>
              <input id="recovery-owner-code" type="password" minLength={48} maxLength={48} pattern="[a-f0-9]{48}" required value={recoveryCode} onChange={e => setRecoveryCode(e.target.value)} />
              <label htmlFor="recovery-owner-new-password">New password (12–128 characters)</label>
              <input id="recovery-owner-new-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={recoveryNewPassword} onChange={e => setRecoveryNewPassword(e.target.value)} />
              <label htmlFor="recovery-owner-confirm-password">Confirm new password</label>
              <input id="recovery-owner-confirm-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={recoveryConfirmPassword} onChange={e => setRecoveryConfirmPassword(e.target.value)} />
              <button type="submit" disabled={busy}>Recover Master Owner Password</button>
            </form>
          </section>
          <button type="button" className="secondary" onClick={() => setShowOwnerSetup(true)} disabled={busy}>First-time Master Owner setup</button>
            </>
          )}
          </>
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
                {grantIssued && <p className="success-note">A short-lived authorization cookie has been issued. It is single-use and limited to the selected purpose. Owner security actions require this grant on the backend.</p>}
                <section className="security-tools">
                  <p className="session-note">Enter your Security PIN here before each sensitive Owner action. Each verification authorizes one action only and expires after five minutes.</p>
                  <label htmlFor="owner-action-pin">Security PIN for the next action</label>
                  <input id="owner-action-pin" type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} autoComplete="off" required value={securityActionPin} onChange={e => setSecurityActionPin(e.target.value)} />
                  <h2>Change Master Owner Password</h2>
                  <form className="security-form" onSubmit={changeOwnerPassword}>
                    <label htmlFor="owner-current-password">Current password</label>
                    <input id="owner-current-password" type="password" autoComplete="current-password" minLength={12} maxLength={128} required value={currentOwnerPassword} onChange={e => setCurrentOwnerPassword(e.target.value)} />
                    <label htmlFor="owner-new-password">New password (12–128 characters)</label>
                    <input id="owner-new-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={newOwnerPassword} onChange={e => setNewOwnerPassword(e.target.value)} />
                    <label htmlFor="owner-confirm-password">Confirm new password</label>
                    <input id="owner-confirm-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={confirmOwnerPassword} onChange={e => setConfirmOwnerPassword(e.target.value)} />
                    <button type="submit" disabled={busy}>Change Owner Password</button>
                  </form>
                  <h2>Offline Password Recovery Codes</h2>
                  <p className="session-note">Generate one-time codes while signed in. Save them securely offline. Anyone with one unused code and your Owner email can reset the Owner password.</p>
                  <form className="security-form" onSubmit={regenerateOwnerRecoveryCodes}>
                    <label htmlFor="owner-recovery-reauth">Re-enter Master Owner password</label>
                    <input id="owner-recovery-reauth" type="password" minLength={12} maxLength={128} required value={recoveryReauthPassword} onChange={e => setRecoveryReauthPassword(e.target.value)} />
                    <button type="submit" disabled={busy}>Generate 10 New Recovery Codes</button>
                  </form>
                  {recoveryCodes.length > 0 && <div className="session-item">
                    <p><strong>Save these codes now. They are displayed only once.</strong></p>
                    <ol>{recoveryCodes.map(code => <li key={code}><code>{code}</code></li>)}</ol>
                    <p className="session-note">Generating another set invalidates all previous unused codes. Do not share these codes.</p>
                  </div>}
                  <h2>Change Security PIN</h2>
                  <form className="security-form" onSubmit={changeOwnerPin}>
                    <label htmlFor="owner-pin-change">New PIN (6–12 digits)</label>
                    <input id="owner-pin-change" type="password" inputMode="numeric" minLength={6} maxLength={12} required value={changePin} onChange={e => setChangePin(e.target.value)} />
                    <label htmlFor="owner-pin-change-confirm">Confirm new PIN</label>
                    <input id="owner-pin-change-confirm" type="password" inputMode="numeric" minLength={6} maxLength={12} required value={confirmChangePin} onChange={e => setConfirmChangePin(e.target.value)} />
                    <label htmlFor="owner-pin-change-password">Re-enter Master Owner password</label>
                    <input id="owner-pin-change-password" type="password" minLength={12} maxLength={128} required value={changePinPassword} onChange={e => setChangePinPassword(e.target.value)} />
                    <button type="submit" disabled={busy}>Change Security PIN</button>
                  </form>
                  <h2>Active Login Sessions</h2>
                  <button type="button" className="secondary" onClick={loadSessions} disabled={busy}>Refresh sessions</button>
                  {sessions.map(session => <article className="session-item" key={session.id}>
                    <p>{session.current ? "This device (current session)" : "Other login session"}</p>
                    <small>Last active: {new Date(session.last_seen_at).toLocaleString()}</small>
                    <small>Expires: {new Date(session.expires_at).toLocaleString()}</small>
                    {session.user_agent && <small>{session.user_agent}</small>}
                    {!session.current && <button type="button" className="secondary" disabled={busy} onClick={() => revokeOwnerSession(session.id)}>Revoke this session</button>}
                  </article>)}
                  <h2>Security Audit History</h2>
                  <form className="security-form" onSubmit={loadSecurityAudit}>
                    <button type="submit" disabled={busy}>View security history using the PIN entered above</button>
                  </form>
                  {securityEvents.map(item => <article className="session-item" key={item.id}>
                    <p>{item.action.replace(/\./g, " · ")}</p>
                    <small>{new Date(item.created_at).toLocaleString()} · {item.outcome}</small>
                  </article>)}
                </section>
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
            <CareerProfile />
            <ApplicantAutomation />
            <button type="button" className="secondary" onClick={signOut} disabled={busy}>Sign out</button>
          </div> : <div className="applicant-session">
            <p className="session-note">Signed in as {owner.email}</p>
            <CareerProfile />
            <ApplicantAutomation />
            <button type="button" className="secondary" onClick={signOut} disabled={busy}>Sign out</button>
          </div>
        )}
        <p className="status-note" role="status">{message}</p>
        {owner?.role === "master_owner" && <p className="notice">Never share your password, PIN or recovery codes in chat, email, screenshots or source code. Current Owner credential and security-management actions require a fresh, single-use PIN grant. Future platform-administration mutations must receive the same backend enforcement before they are exposed.</p>}
      </section>
      {owner && <aside className="assistant-dock" aria-label="FutureChange AI assistant">
        <div className="assistant-dock-copy"><strong>FutureChange AI</strong><span>Application knowledge assistant · connection pending</span></div>
        <div className="assistant-composer" aria-disabled="true">
          <input type="text" disabled placeholder="Ask about your career workspace, applications or FutureChange…" aria-label="Ask FutureChange AI" />
          <button type="button" disabled aria-label="Send message">↑</button>
        </div>
        <small>AI responses will be enabled when the authenticated assistant service is integrated. No messages are sent from this preview.</small>
      </aside>}
      <footer>FUTURECHANGE <span>·</span> SECURITY FOUNDATION <span>·</span> DEVELOPMENT PREVIEW</footer>
    </main>
  );
}
