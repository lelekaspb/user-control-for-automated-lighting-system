"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import Icon from "../components/Icon";
import { changeAccessPassword } from "./password-actions";

const passwordHint = "8–64 characters. Letters with accents and emoji count as more than one.";

export default function AccessPasswordSettings({ busy, run }: {
  busy: boolean;
  run: (operation: () => Promise<void>) => Promise<void>;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNext, setShowNext] = useState(false);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [changing, setChanging] = useState(false);
  const [pendingChange, setPendingChange] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);

  function requestChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || pendingChange) return;
    setFeedback(null);
    setPendingChange(true);
  }

  async function confirmChange() {
    if (busy || !pendingChange) return;
    await run(async () => {
      setPendingChange(false);
      setChanging(true);
      setFeedback(null);
      try {
        const result = await changeAccessPassword(current, next, confirmation);
        if (result.ok) {
          setCurrent("");
          setNext("");
          setConfirmation("");
          setShowCurrent(false);
          setShowNext(false);
          setShowConfirmation(false);
          setFeedback({ error: false, text: "Password changed. Other browsers and devices must log in again with the new password to control the lights." });
        } else {
          setFeedback({ error: true, text: result.error ?? "The password change could not be confirmed." });
        }
      } catch {
        setFeedback({ error: true, text: "The change could not be confirmed. Your password may have changed; try logging in with the new password, then the old one if needed." });
      } finally {
        setChanging(false);
      }
    });
  }

  return <section className="card control-card wifi-card" aria-labelledby="access-password-title">
    <div className="card-heading"><span className="icon-tile"><Icon name="lock" size={28}/></span><div><h3 id="access-password-title">Access password</h3><p>Change the password used to log in</p></div></div>
    <form className="wifi-form" onSubmit={requestChange}>
      <label htmlFor="access-current">Current password</label>
      <div className="wifi-password-field">
        <input id="access-current" type={showCurrent ? "text" : "password"} autoComplete="current-password" required disabled={busy} value={current} onChange={event => { setCurrent(event.target.value); setPendingChange(false); }}/>
        <button type="button" className="wifi-password-toggle" aria-label={showCurrent ? "Hide current password" : "Show current password"} aria-controls="access-current" aria-pressed={showCurrent} disabled={busy} onClick={() => setShowCurrent(value => !value)}><Icon name={showCurrent ? "eyeOff" : "eye"} size={20}/></button>
      </div>
      <p className="password-hint-spacer" aria-hidden="true">{passwordHint}</p>
      <label htmlFor="access-new">New password</label>
      <div className="wifi-password-field">
        <input id="access-new" type={showNext ? "text" : "password"} autoComplete="new-password" aria-describedby="access-password-hint" required disabled={busy} value={next} onChange={event => { setNext(event.target.value); setPendingChange(false); }}/>
        <button type="button" className="wifi-password-toggle" aria-label={showNext ? "Hide new password" : "Show new password"} aria-controls="access-new" aria-pressed={showNext} disabled={busy} onClick={() => setShowNext(value => !value)}><Icon name={showNext ? "eyeOff" : "eye"} size={20}/></button>
      </div>
      <p id="access-password-hint">{passwordHint}</p>
      <label htmlFor="access-confirm">Confirm new password</label>
      <div className="wifi-password-field">
        <input id="access-confirm" type={showConfirmation ? "text" : "password"} autoComplete="new-password" required disabled={busy} value={confirmation} onChange={event => { setConfirmation(event.target.value); setPendingChange(false); }}/>
        <button type="button" className="wifi-password-toggle" aria-label={showConfirmation ? "Hide password confirmation" : "Show password confirmation"} aria-controls="access-confirm" aria-pressed={showConfirmation} disabled={busy} onClick={() => setShowConfirmation(value => !value)}><Icon name={showConfirmation ? "eyeOff" : "eye"} size={20}/></button>
      </div>
      <p>Your lighting device must be online to change the password.</p>
      <button className="button primary" disabled={busy} type="submit">{changing ? "Changing password…" : "Change password…"}</button>
      {pendingChange && <div className="wifi-confirm" role="group" aria-labelledby="password-change-confirm-title">
        <strong id="password-change-confirm-title">Change your password?</strong>
        <p>Other browsers and devices will need to log in again with the new password to control the lights.</p>
        <div className="wifi-actions"><button type="button" className="button primary" disabled={busy} onClick={() => void confirmChange()}>Confirm password change</button><button type="button" className="button subtle" disabled={busy} onClick={() => setPendingChange(false)}>Cancel</button></div>
      </div>}
      {feedback && <div className={`feedback ${feedback.error ? "error" : "success"}`} role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
    </form>
  </section>;
}
