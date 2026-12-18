"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import Icon from "../components/Icon";
import { changeAccessPassword } from "./password-actions";

export default function AccessPasswordSettings() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingChange, setPendingChange] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const inFlight = useRef(false);

  function requestChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || pendingChange) return;
    setFeedback(null);
    setPendingChange(true);
  }

  async function confirmChange() {
    if (inFlight.current || !pendingChange) return;
    inFlight.current = true;
    setPendingChange(false);
    setBusy(true);
    setFeedback(null);
    try {
      const result = await changeAccessPassword(current, next, confirmation);
      if (result.ok) {
        setCurrent("");
        setNext("");
        setConfirmation("");
        setFeedback({ error: false, text: "Password changed. Other browsers and devices must log in again with the new password to control the lights." });
      } else {
        setFeedback({ error: true, text: result.error ?? "The password change could not be confirmed." });
      }
    } catch {
      setFeedback({ error: true, text: "The change could not be confirmed. Your password may have changed; try logging in with the new password, then the old one if needed." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <section className="card control-card wifi-card" aria-labelledby="access-password-title">
    <div className="card-heading"><span className="icon-tile"><Icon name="settings" size={28}/></span><div><h3 id="access-password-title">Access password</h3><p>Change the password used to log in</p></div></div>
    <form className="wifi-form" onSubmit={requestChange}>
      <label htmlFor="access-current">Current password</label>
      <input id="access-current" type="password" autoComplete="current-password" required disabled={busy} value={current} onChange={event => { setCurrent(event.target.value); setPendingChange(false); }}/>
      <label htmlFor="access-new">New password</label>
      <input id="access-new" type="password" autoComplete="new-password" aria-describedby="access-password-hint" required disabled={busy} value={next} onChange={event => { setNext(event.target.value); setPendingChange(false); }}/>
      <p id="access-password-hint">8–64 characters. Letters with accents and emoji count as more than one.</p>
      <label htmlFor="access-confirm">Confirm new password</label>
      <input id="access-confirm" type="password" autoComplete="new-password" required disabled={busy} value={confirmation} onChange={event => { setConfirmation(event.target.value); setPendingChange(false); }}/>
      <p>Your lighting device must be online to change the password.</p>
      <button className="button primary" disabled={busy} type="submit">{busy ? "Changing password…" : "Change password…"}</button>
      {pendingChange && <div className="wifi-confirm" role="group" aria-labelledby="password-change-confirm-title">
        <strong id="password-change-confirm-title">Change your password?</strong>
        <p>Other browsers and devices will need to log in again with the new password to control the lights.</p>
        <div className="wifi-actions"><button type="button" className="button primary" disabled={busy} onClick={() => void confirmChange()}>Confirm password change</button><button type="button" className="button subtle" disabled={busy} onClick={() => setPendingChange(false)}>Cancel</button></div>
      </div>}
      {feedback && <div className={`feedback ${feedback.error ? "error" : "success"}`} role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
    </form>
  </section>;
}
