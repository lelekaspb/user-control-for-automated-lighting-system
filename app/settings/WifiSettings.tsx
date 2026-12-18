"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import Icon from "../components/Icon";
import { addWifiNetwork, connectWifiNetwork, forgetAllWifiNetworks, forgetWifiNetwork, getCurrentWifiNetwork, getSavedWifiNetworks } from "./actions";
import AccessPasswordSettings from "./AccessPasswordSettings";

type Feedback = { error: boolean; text: string };
type PendingRemoval = { kind: "one"; ssid: string } | { kind: "all" };

export default function WifiSettings() {
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [forgetSsid, setForgetSsid] = useState("");
  const [networks, setNetworks] = useState<string[] | null>(null);
  const [currentNetwork, setCurrentNetwork] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inFlight = useRef(false);
  const forgetInput = useRef<HTMLInputElement>(null);

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await operation();
    } catch {
      setFeedback({ error: true, text: "The request failed. Please try again." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const result = await addWifiNetwork(ssid, password);
      if (result.ok) {
        setSsid("");
        setPassword("");
        setFeedback({ error: false, text: "Add command published. The device has not confirmed it; refresh the report after it processes the command." });
      } else {
        setFeedback({ error: true, text: result.error ?? "Could not publish the add command." });
      }
    });
  }

  function loadNetworks() {
    void run(async () => {
      const [result, current] = await Promise.all([getSavedWifiNetworks(), getCurrentWifiNetwork()]);
      if (result.ok && result.networks) {
        setNetworks(result.networks);
        setCurrentNetwork(current.ok && current.current ? current.current : null);
        setFeedback({ error: false, text: current.ok ? "Last reported networks loaded. They may be out of date." : "Network list loaded, but the current network is unavailable." });
      } else {
        setNetworks(null);
        setCurrentNetwork(null);
        setFeedback({ error: true, text: result.error ?? "Could not read the saved network report." });
      }
    });
  }

  function confirmSwitch() {
    if (!pendingSwitch) return;
    const target = pendingSwitch;
    void run(async () => {
      setPendingSwitch(null);
      setCurrentNetwork(null);
      const result = await connectWifiNetwork(target);
      if (result.current) setCurrentNetwork(result.current);
      setFeedback(result.ok
        ? { error: false, text: `The device confirmed connection to ${target}.` }
        : { error: true, text: result.error ?? "The network switch could not be confirmed." });
    });
  }

  function requestRemoval(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!forgetSsid || forgetSsid !== forgetSsid.trim() || forgetSsid === "all") {
      setFeedback({ error: true, text: "Enter an exact network name without leading or trailing spaces. The name 'all' cannot be removed individually." });
      return;
    }
    setFeedback(null);
    setPendingRemoval({ kind: "one", ssid: forgetSsid });
  }

  function confirmRemoval() {
    if (!pendingRemoval) return;
    void run(async () => {
      const result = pendingRemoval.kind === "all"
        ? await forgetAllWifiNetworks()
        : await forgetWifiNetwork(pendingRemoval.ssid);
      if (result.ok) {
        setForgetSsid("");
        setPendingRemoval(null);
        setFeedback({ error: false, text: "Forget command published. The device has not confirmed it; refresh the report after it processes the command." });
      } else {
        setFeedback({ error: true, text: result.error ?? "Could not publish the forget command." });
      }
    });
  }

  return <div className="dashboard-content">
    <div className="page-heading"><span className="eyebrow">DEVICE SETTINGS</span><h2>Settings</h2><p>Manage device access and Wi-Fi networks.</p></div>
    {feedback && <div className={`feedback settings-feedback ${feedback.error ? "error" : "success"}`} role={feedback.error ? "alert" : "status"}><Icon name={feedback.error ? "info" : "check"} size={21}/><span>{feedback.text}{feedback.error && feedback.text === "Login required" && <>{" – "}<Link href="/login" className="underline">log in</Link></>}</span></div>}
    <div className="settings-grid">
      <section className="card control-card wifi-card" aria-labelledby="wifi-add-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="wifi" size={28}/></span><div><h3 id="wifi-add-title">Save a network for later</h3><p>When it starts, the device tries its saved networks. It won&apos;t check these details or switch networks now.</p></div></div>
        <form className="wifi-form" onSubmit={add}>
          <label htmlFor="wifi-ssid">Network name (SSID)</label>
          <input id="wifi-ssid" value={ssid} onChange={event => setSsid(event.target.value)} aria-describedby="wifi-ssid-hint" required disabled={busy} autoComplete="off"/>
          <p id="wifi-ssid-hint">Type it exactly as it appears on your phone or router, including capital letters.</p>
          <label htmlFor="wifi-password">Wi-Fi password</label>
          <input id="wifi-password" type="password" value={password} onChange={event => setPassword(event.target.value)} aria-describedby="wifi-password-hint" required disabled={busy} autoComplete="new-password"/>
          <p id="wifi-password-hint">8–63 characters, as set on your router.</p>
          <button className="button primary" disabled={busy} type="submit">Save network</button>
        </form>
      </section>
      <section className="card control-card wifi-card" aria-labelledby="wifi-forget-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="settings" size={28}/></span><div><h3 id="wifi-forget-title">Forget networks</h3><p>Remove saved Wi-Fi credentials</p></div></div>
        <div className="wifi-card-body">
          <p>Removing the last usable network may require the ESP32 setup portal after a restart. The current connection may remain active until then.</p>
          <form className="wifi-form" onSubmit={requestRemoval}>
            <label htmlFor="wifi-forget">Network name to forget</label>
            <input ref={forgetInput} id="wifi-forget" value={forgetSsid} onChange={event => { setForgetSsid(event.target.value); setPendingRemoval(null); }} required disabled={busy} autoComplete="off"/>
            <div className="wifi-actions"><button className="button subtle" disabled={busy} type="submit">Forget network…</button><button className="button danger" disabled={busy} type="button" onClick={() => { setFeedback(null); setPendingRemoval({ kind: "all" }); }}>Forget all…</button></div>
          </form>
          {pendingRemoval && <div className="wifi-confirm" role="group" aria-labelledby="wifi-confirm-title">
            <strong id="wifi-confirm-title">{pendingRemoval.kind === "all" ? "Forget all saved networks?" : <>Forget &quot;{pendingRemoval.ssid}&quot;?</>}</strong>
            <p>{pendingRemoval.kind === "all" ? "This removes every saved network. You may need the setup portal to reconnect after restart." : "This removes the saved credentials for this network."}</p>
            <div className="wifi-actions"><button type="button" className="button danger" disabled={busy} onClick={confirmRemoval}>Confirm removal</button><button type="button" className="button subtle" disabled={busy} onClick={() => setPendingRemoval(null)}>Cancel</button></div>
          </div>}
        </div>
      </section>
      <section className="card control-card wifi-card" aria-labelledby="wifi-saved-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="sensors" size={28}/></span><div><h3 id="wifi-saved-title">Saved networks</h3><p>Last list reported by the ESP32</p></div></div>
        <div className="wifi-card-body">
          <p>The broker retains the last reports; the list and current network may be stale.</p>
          <button className="button subtle" disabled={busy} onClick={loadNetworks}>{networks === null ? "Load saved networks" : "Refresh list"}</button>
          {currentNetwork && networks && !networks.includes(currentNetwork) && <p>Last reported current network: {currentNetwork} (not in the saved list).</p>}
          {networks !== null && (networks.length === 0 ? <p>No networks in the last report.</p> : <ul className="wifi-list">{networks.map((network, index) => <li key={`${index}-${network}`}><span>{network}{network === currentNetwork && <strong> (last reported current)</strong>}</span><div className="wifi-actions"><button type="button" className="button subtle" disabled={busy || network === currentNetwork} onClick={() => setPendingSwitch(network)}>Connect…</button><button type="button" className="button subtle" disabled={busy} onClick={() => { setForgetSsid(network); setPendingRemoval(null); forgetInput.current?.focus(); }}>Select for removal</button></div></li>)}</ul>)}
          {pendingSwitch && <div className="wifi-confirm" role="group" aria-labelledby="wifi-switch-title">
            <strong id="wifi-switch-title">Connect to &quot;{pendingSwitch}&quot;?</strong>
            <p>The device will disconnect temporarily and try to return to its previous network if the new connection or MQTT fails. This choice does not change startup order.</p>
            <div className="wifi-actions"><button type="button" className="button primary" disabled={busy} onClick={confirmSwitch}>Confirm connection</button><button type="button" className="button subtle" disabled={busy} onClick={() => setPendingSwitch(null)}>Cancel</button></div>
          </div>}
        </div>
      </section>
      <AccessPasswordSettings/>
    </div>
  </div>;
}
