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
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const inFlight = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await changeAccessPassword(current, next, confirmation);
      if (result.ok) {
        setCurrent("");
        setNext("");
        setConfirmation("");
        setFeedback({ error: false, text: "Password changed. You can continue using this session." });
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
    <form className="wifi-form" onSubmit={submit}>
      <label htmlFor="access-current">Current password</label>
      <input id="access-current" type="password" autoComplete="current-password" required disabled={busy} value={current} onChange={event => setCurrent(event.target.value)}/>
      <label htmlFor="access-new">New password</label>
      <input id="access-new" type="password" autoComplete="new-password" required disabled={busy} value={next} onChange={event => setNext(event.target.value)}/>
      <label htmlFor="access-confirm">Confirm new password</label>
      <input id="access-confirm" type="password" autoComplete="new-password" required disabled={busy} value={confirmation} onChange={event => setConfirmation(event.target.value)}/>
      <p>Use 8–64 bytes. Upload the updated device software before using this feature; the device must be online to confirm the change.</p>
      <p>Other signed-in sessions can still view pages until they expire, but their device commands will no longer work.</p>
      <button className="button primary" disabled={busy} type="submit">{busy ? "Changing password…" : "Change password"}</button>
      {feedback && <div className={`feedback ${feedback.error ? "error" : "success"}`} role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
    </form>
  </section>;
}
