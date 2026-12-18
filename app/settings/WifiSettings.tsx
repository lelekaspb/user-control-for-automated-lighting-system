"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  const [showPassword, setShowPassword] = useState(false);
  const [networks, setNetworks] = useState<string[] | null>(null);
  const [listLoadedAt, setListLoadedAt] = useState<string | null>(null);
  const [loadingNetworks, setLoadingNetworks] = useState(true);
  const [currentNetwork, setCurrentNetwork] = useState<string | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [testingNetwork, setTestingNetwork] = useState<{ target: string; previous: string | null } | null>(null);
  const [testResult, setTestResult] = useState<(Feedback & { network: string }) | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inFlight = useRef(false);

  const updateNetworks = useCallback((report: string[]) => {
    setNetworks(report);
    setListLoadedAt(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  }, []);

  const run = useCallback(async (operation: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await operation();
    } catch {
      setFeedback({ error: true, text: "The request failed. Please try again." });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      setFeedback(null);
      const result = await addWifiNetwork(ssid, password);
      if (result.ok || ("published" in result && result.published)) {
        setSsid("");
        setPassword("");
        setShowPassword(false);
      }
      if (result.ok && "networks" in result && result.networks) {
        updateNetworks(result.networks);
        setFeedback({ error: false, text: "Saved network list updated. The password has not been tested." });
      } else {
        setFeedback({ error: true, text: result.error ?? "Could not update the saved network list." });
      }
    });
  }

  const loadNetworks = useCallback(() => {
    void run(async () => {
      setFeedback(null);
      setLoadingNetworks(true);
      setTestResult(null);
      try {
        const [result, current] = await Promise.all([getSavedWifiNetworks(), getCurrentWifiNetwork()]);
        if (result.ok && result.networks) {
          updateNetworks(result.networks);
          setCurrentNetwork(current.ok && current.current ? current.current : null);
          if (!current.ok) setFeedback({ error: true, text: "Network list loaded, but the current network is unavailable." });
        } else {
          setNetworks(null);
          setListLoadedAt(null);
          setCurrentNetwork(null);
          setFeedback({ error: true, text: result.error ?? "Could not read the saved network report." });
        }
      } finally {
        setLoadingNetworks(false);
      }
    });
  }, [run, updateNetworks]);

  useEffect(() => {
    // The list is read automatically when the settings page opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadNetworks();
  }, [loadNetworks]);

  function confirmSwitch() {
    if (!pendingSwitch) return;
    const target = pendingSwitch;
    const previous = currentNetwork;
    void run(async () => {
      setFeedback(null);
      setPendingSwitch(null);
      setCurrentNetwork(null);
      setTestingNetwork({ target, previous });
      setTestResult(null);
      try {
        const result = await connectWifiNetwork(target);
        if (result.current) setCurrentNetwork(result.current);
        setTestResult(result.ok
          ? { network: target, error: false, text: "Connected" }
          : { network: target, error: true, text: result.error ?? "The network switch could not be confirmed." });
      } catch {
        setTestResult({ network: target, error: true, text: "The network test could not be confirmed. The light may still be reconnecting." });
      } finally {
        setTestingNetwork(null);
      }
    });
  }

  function confirmRemoval() {
    if (!pendingRemoval) return;
    void run(async () => {
      setFeedback(null);
      const result = pendingRemoval.kind === "all"
        ? await forgetAllWifiNetworks()
        : await forgetWifiNetwork(pendingRemoval.ssid);
      if (result.ok || ("published" in result && result.published)) {
        setPendingRemoval(null);
      }
      if (result.ok && result.networks) {
        updateNetworks(result.networks);
        setFeedback({ error: false, text: "Saved network list updated." });
      } else {
        setFeedback({ error: true, text: result.error ?? "Could not update the saved network list." });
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
          <p>To change a saved network&apos;s password, save it again with the same name.</p>
          <label htmlFor="wifi-ssid">Network name (SSID)</label>
          <input id="wifi-ssid" value={ssid} onChange={event => setSsid(event.target.value)} aria-describedby="wifi-ssid-hint" required disabled={busy} autoComplete="off"/>
          <p id="wifi-ssid-hint">Type it exactly as it appears on your phone or router, including capital letters.</p>
          <label htmlFor="wifi-password">Wi-Fi password</label>
          <div className="wifi-password-field">
            <input id="wifi-password" type={showPassword ? "text" : "password"} value={password} onChange={event => setPassword(event.target.value)} aria-describedby="wifi-password-hint" required disabled={busy} autoComplete="new-password"/>
            <button type="button" className="wifi-password-toggle" aria-label={showPassword ? "Hide Wi-Fi password" : "Show Wi-Fi password"} aria-controls="wifi-password" aria-pressed={showPassword} disabled={busy} onClick={() => setShowPassword(value => !value)}><Icon name={showPassword ? "eyeOff" : "eye"} size={20}/></button>
          </div>
          <p id="wifi-password-hint">8–63 characters, as set on your router.</p>
          <button className="button primary" disabled={busy} type="submit">Save network</button>
        </form>
      </section>
      <section className="card control-card wifi-card" aria-labelledby="wifi-saved-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="sensors" size={28}/></span><div><h3 id="wifi-saved-title">Saved networks</h3><p>Saved networks on your light</p></div></div>
        <div className="wifi-card-body">
          <p>Testing tries the saved password. Your light must be within range of the network.</p>
          <div className="wifi-list-refresh"><button className="button subtle" disabled={busy} onClick={loadNetworks}>Refresh list</button>{listLoadedAt && <span>Loaded {listLoadedAt}</span>}</div>
          {loadingNetworks ? <p role="status">Loading saved networks…</p> : networks !== null && <p>Shows what your light last reported.</p>}
          {currentNetwork && networks && !networks.includes(currentNetwork) && <p>Last reported current network: {currentNetwork} (not in the saved list).</p>}
          {networks !== null && (networks.length === 0 ? <p>No networks in the last report.</p> :
            <ul className="wifi-list">{networks.map((network, index) => <li key={`${index}-${network}`}>
              <div className="wifi-network-info">
                <span>{network}</span>
                {network === currentNetwork && <strong className="wifi-network-badge" role={testResult?.network === network && !testResult.error ? "status" : undefined}>{testResult?.network === network && !testResult.error ? "✓ Connected" : "Connected"}</strong>}
                {testingNetwork?.target === network && <small className="wifi-test-status" role="status">Testing {network}… This may take over a minute. Your light may be offline during the test. If it fails, it will try to return to its previous network{testingNetwork.previous && <> (last reported: {testingNetwork.previous})</>}.</small>}
                {testResult?.network === network && testResult.error && <small className="wifi-test-error" role="alert">{testResult.text}{testResult.text === "Login required" && <>{" – "}<Link href="/login" className="underline">log in</Link></>}</small>}
                {(network === "all" || network !== network.trim()) && <small>Cannot forget this network individually; use Forget all.</small>}
              </div>
              <div className="wifi-actions">{network !== currentNetwork && <button type="button" className="button subtle" aria-label={`${testingNetwork?.target === network ? "Testing" : "Test"} ${network}`} disabled={busy} onClick={() => { setPendingRemoval(null); setPendingSwitch(network); }}>{testingNetwork?.target === network ? <><svg className="wifi-spinner" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="9" opacity=".25"/><path d="M12 3a9 9 0 0 1 9 9" strokeLinecap="round"/></svg>Testing…</> : "Test now…"}</button>}<button type="button" className="button subtle" aria-label={`Forget ${network}`} disabled={busy || network === "all" || network !== network.trim()} onClick={() => { setFeedback(null); setPendingSwitch(null); setPendingRemoval({ kind: "one", ssid: network }); }}>Forget…</button></div>
            </li>)}</ul>)}
          {networks !== null && networks.length > 0 && <button className="button danger" disabled={busy} type="button" onClick={() => { setFeedback(null); setPendingSwitch(null); setPendingRemoval({ kind: "all" }); }}>Forget all…</button>}
          {pendingRemoval && <div className="wifi-confirm" role="group" aria-labelledby="wifi-confirm-title">
            <strong id="wifi-confirm-title">{pendingRemoval.kind === "all" ? "Forget all saved networks?" : <>Forget &quot;{pendingRemoval.ssid}&quot;?</>}</strong>
            <p>{pendingRemoval.kind === "all" ? "This removes every saved network. If your light restarts without a working network, you'll need to set it up again through the setup portal." : pendingRemoval.ssid === currentNetwork ? "This removes the saved credentials. If still connected, your light may stay on this network until it restarts, then it won't use it again. If no working network remains, use the setup portal to reconnect." : "This removes the saved credentials for this network. If no working network remains after a restart, use the setup portal to reconnect."}</p>
            <div className="wifi-actions"><button type="button" className="button danger" disabled={busy} onClick={confirmRemoval}>Confirm removal</button><button type="button" className="button subtle" disabled={busy} onClick={() => setPendingRemoval(null)}>Cancel</button></div>
          </div>}
          {pendingSwitch && <div className="wifi-confirm" role="group" aria-labelledby="wifi-switch-title">
            <strong id="wifi-switch-title">Test &quot;{pendingSwitch}&quot;?</strong>
            <p>The light will switch to this network if the test succeeds. If the network or device service cannot be reached within 30 seconds, it will try to return to its previous network. Reconnecting may take longer or fail. Startup order does not change.</p>
            <div className="wifi-actions"><button type="button" className="button primary" disabled={busy} onClick={confirmSwitch}>Test network</button><button type="button" className="button subtle" disabled={busy} onClick={() => setPendingSwitch(null)}>Cancel</button></div>
          </div>}
        </div>
      </section>
      <AccessPasswordSettings busy={busy} run={run}/>
    </div>
  </div>;
}
