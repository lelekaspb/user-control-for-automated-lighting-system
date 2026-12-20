"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import Icon from "../components/Icon";
import Link from "next/link";
import { formatTime } from "@/lib/format-time";
import { getBatteryStatus, getLightingState, setBrightness, setColor, setLdrEnabled, setLdrThreshold } from "./actions";
import { simulateLightsOn } from "./thresholdSimulation";

type LightingState = { color: string; brightness: number; brightnessRaw: number; threshold: number; ldrEnabled: boolean | null };

type BatteryReading = {
  timestamp: number | null;
  stale: boolean;
  checkedAt: number;
} & ({ status: "low_voltage" } | {
  status: "measured";
  voltage: number;
  percent: number;
  currentMa: number;
});

function batteryReportAge(timestamp: number, checkedAt: number) {
  const seconds = Math.max(0, Math.floor((checkedAt - timestamp * 1000) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function BatteryStatus() {
  const [reading, setReading] = useState<BatteryReading | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await getBatteryStatus();
        if (!active) return;
        if (result.ok && result.status === "low_voltage") {
          setReading({ status: "low_voltage", timestamp: result.timestamp, stale: result.stale, checkedAt: Date.now() });
          setError(null);
        } else if (result.ok && result.status === "measured") {
          setReading({
            status: "measured",
            voltage: result.voltage, percent: result.percent, currentMa: result.currentMa,
            timestamp: result.timestamp, stale: result.stale, checkedAt: Date.now(),
          });
          setError(null);
        } else {
          setReading(null);
          setError(result.error ?? "Battery report unavailable.");
        }
      } catch {
        if (!active) return;
        setReading(null);
        setError("Could not read the battery report.");
      } finally {
        if (active) timer = setTimeout(refresh, 60000);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  const reportAgeMs = reading?.timestamp != null ? reading.checkedAt - reading.timestamp * 1000 : null;
  const oldReport = reportAgeMs !== null && reportAgeMs >= 3 * 60 * 1000;
  const veryOldReport = reportAgeMs !== null && reportAgeMs > 10 * 60 * 1000;
  const uncertainTime = reading?.timestamp === null || (reportAgeMs !== null && reportAgeMs < -60000);
  const probablySwitchedOff = veryOldReport && reading?.status === "measured" && reading.percent < 10;

  return <section className="card control-card battery-card" aria-labelledby="battery-title">
    <div className="card-heading"><span className="icon-tile"><Icon name="battery" size={28}/></span><div><h3 id="battery-title">Battery</h3></div></div>
    <div className="battery-content" role="status">
      {error ? <p className="battery-error">{error}</p> : !reading ? <p>Loading battery report…</p> : <>
        {reading.status === "low_voltage" ? <p className="battery-error battery-warning battery-warning--critical">Battery not detected. Check the battery and wiring.</p> : <>
          <div className="battery-values">
            <div><span>Estimated charge</span><strong>{reading.percent}%</strong></div>
            <div><span>Voltage</span><strong>{reading.voltage.toFixed(2)} V</strong></div>
            <div><span>Current</span><strong>{reading.currentMa.toFixed(1)} mA</strong></div>
          </div>
          {reading.percent < 20 && <p className={`battery-warning ${reading.percent < 10 ? "battery-warning--critical" : "battery-warning--low"}`}>
            {probablySwitchedOff ? "Last report showed an almost empty battery. The light has probably switched off." : reading.percent === 0 ? "Battery empty. Charge it to use the light." : reading.percent < 10 ? "Battery almost empty. The light may switch off soon." : "Battery low. The light needs sun or charging soon."}
          </p>}
        </>}
        <p>
          {reading.timestamp === null ? <strong>Last update time unavailable</strong> : <>
            <strong>{oldReport || uncertainTime ? "Last update" : "Updated"} {uncertainTime ? "time is in the future" : batteryReportAge(reading.timestamp, reading.checkedAt)}</strong>
            {" "}({formatTime(new Date(reading.timestamp * 1000))})
          </>}.
          {(oldReport || uncertainTime) && !probablySwitchedOff && <> {veryOldReport ? "The device may be offline." : "The device may be offline or out of battery."}{reading.timestamp !== null && uncertainTime && " Check the device clock."}</>}
        </p>
        {reading.status === "measured" && <p>The charge is estimated from the battery voltage. It is not a safety monitor.</p>}
      </>}
    </div>
  </section>;
}

export default function LightControls() {
  const [color, setColorValue] = useState("#ffffff");
  const [brightness, setBrightnessValue] = useState(50);
  const [ldrThreshold, setLdrThresholdValue] = useState(220);
  const [previewAmbient, setPreviewAmbient] = useState(100);
  const [previewLightsOn, setPreviewLightsOn] = useState(true);
  const [sending, setSending] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [automationMessage, setAutomationMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [deviceSettings, setDeviceSettings] = useState<LightingState | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const busy = useRef(false);
  const settingsRequest = useRef(0);
  const settingsMounted = useRef(false);
  const editVersions = useRef({ color: 0, brightness: 0, threshold: 0 });
  const previewAmbientRef = useRef(100);
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const daylight = previewAmbient / 4095;
  const previewLightsActive = deviceSettings?.ldrEnabled !== false && previewLightsOn;

  const refreshSettings = useCallback(async (preserveThreshold = false) => {
    const request = ++settingsRequest.current;
    const versions = { ...editVersions.current };
    setSettingsError(null);
    try {
      const result = await getLightingState();
      if (!settingsMounted.current || request !== settingsRequest.current) return;
      if (!result.ok || !result.state) {
        setDeviceSettings(null);
        setCheckedAt(null);
        setSettingsError(result.error ?? "Could not read device settings.");
        return;
      }
      const state = result.state;
      setDeviceSettings(state);
      setCheckedAt(formatTime(new Date()));
      setSettingsError(null);
      if (editVersions.current.color === versions.color) setColorValue(state.color);
      if (editVersions.current.brightness === versions.brightness) setBrightnessValue(state.brightness);
      if (!preserveThreshold && editVersions.current.threshold === versions.threshold) {
        setLdrThresholdValue(state.threshold);
      }
      setPreviewLightsOn(previous => simulateLightsOn(previous, previewAmbientRef.current, state.threshold));
      return state;
    } catch {
      if (!settingsMounted.current || request !== settingsRequest.current) return;
      setDeviceSettings(null);
      setCheckedAt(null);
      setSettingsError("Could not read device settings.");
    } finally {
      if (settingsMounted.current && request === settingsRequest.current) setLoadingSettings(false);
    }
  }, []);

  useEffect(() => {
    settingsMounted.current = true;
    const requestRef = settingsRequest;
    // The state updates occur after the device request completes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshSettings();
    return () => { settingsMounted.current = false; requestRef.current++; };
  }, [refreshSettings]);

  function requestSettingsRefresh() {
    if (busy.current) return;
    setLoadingSettings(true);
    setAutomationMessage(null);
    void refreshSettings();
  }

  async function applyColor() {
    if (busy.current) return;
    busy.current = true;
    editVersions.current.color++;
    setSending(true);
    setMessage(null);
    try {
      const result = await setColor(color);
      setMessage({ error: !result.ok, text: result.ok ? "Colour sent. Select Refresh under Your light to check the setting." : result.error ?? "Could not send the colour. Please try again." });
    } catch {
      setMessage({ error: true, text: "The colour request failed. Please try again." });
    } finally { busy.current = false; setSending(false); }
  }

  async function applyBrightness() {
    if (busy.current) return;
    busy.current = true;
    editVersions.current.brightness++;
    setSending(true);
    setMessage(null);
    try {
      const result = await setBrightness(brightness);
      setMessage({ error: !result.ok, text: result.ok ? "Brightness sent. Select Refresh under Your light to check the setting." : result.error ?? "Could not send the brightness. Please try again." });
    } catch {
      setMessage({ error: true, text: "The brightness request failed. Please try again." });
    } finally { busy.current = false; setSending(false); }
  }
  async function applyLdrThreshold() {
    if (busy.current || loadingSettings) return;
    busy.current = true;
    editVersions.current.threshold++;
    setSending(true);
    setMessage(null);
    try {
      const result = await setLdrThreshold(ldrThreshold);
      if (!result.ok) {
        setMessage({ error: true, text: result.error ?? "Could not save the dark level." });
        return;
      }
      setLoadingSettings(true);
      const state = await refreshSettings(true);
      setMessage(state?.threshold === ldrThreshold
        ? { error: false, text: "Dark level saved. Your light confirmed the setting." }
        : { error: true, text: state ? "Dark level sent, but your light reported a different setting. Select Refresh to check again." : "Dark level sent, but your light could not confirm the setting. Select Refresh to try again." });
    } catch {
      setMessage({ error: true, text: "The automatic lighting request failed. Please try again." });
    } finally { busy.current = false; setSending(false); }
  }
  async function applyLdrEnabled(enabled: boolean) {
    if (busy.current || loadingSettings || deviceSettings?.ldrEnabled == null || deviceSettings.ldrEnabled === enabled) return;
    busy.current = true;
    setSending(true);
    setLoadingSettings(true);
    setMessage(null);
    setAutomationMessage({ error: false, text: "Sending request…" });
    try {
      const result = await setLdrEnabled(enabled);
      setAutomationMessage({ error: !result.ok, text: result.ok ? "Automatic lighting setting sent. Checking your light…" : result.error ?? "Could not send the automatic lighting setting. Please try again." });
      const state = await refreshSettings(true);
      if (result.ok) {
        setAutomationMessage(state?.ldrEnabled === enabled
          ? { error: false, text: `Automatic lighting ${enabled ? "enabled" : "disabled"}. Your light confirmed the setting.` }
          : { error: true, text: state?.ldrEnabled == null ? "Automatic lighting setting sent, but your light could not confirm it. Select Refresh to try again." : "Automatic lighting setting sent, but your light reported a different setting. Select Refresh to check again." });
      }
    } catch {
      setDeviceSettings(null);
      setCheckedAt(null);
      setSettingsError("Could not verify device settings. Select Refresh to try again.");
      setLoadingSettings(false);
      setAutomationMessage({ error: true, text: "The automatic lighting request failed. Select Refresh and try again." });
    } finally { busy.current = false; setSending(false); }
  }
  function changeThreshold(value: number) {
    editVersions.current.threshold++;
    setLdrThresholdValue(value);
  }
  function changePreviewAmbient(value: number) {
    previewAmbientRef.current = value;
    setPreviewAmbient(value);
    if (deviceSettings) setPreviewLightsOn(previous => simulateLightsOn(previous, value, deviceSettings.threshold));
  }
  return <div className="dashboard-content">
    <div className="page-heading"><div><span className="eyebrow">LIGHTING CONTROL</span><h2>Dashboard</h2><p>Make your balcony feel just right.</p></div></div>
    <section className="card connection-card" aria-labelledby="device-settings-title">
      <div className="card-heading"><span className="icon-tile"><Icon name="wifi" size={28}/></span><div><h3 id="device-settings-title">Your light</h3></div></div>
      <div className="connection-actions">
        <span className={`connection-badge ${loadingSettings ? "checking" : deviceSettings ? "connected" : "unknown"}`} role="status"><span/>{loadingSettings ? "Checking light…" : deviceSettings ? `Online at last check${checkedAt ? ` · ${checkedAt}` : ""}` : "Not confirmed"}</span>
        <button className="button subtle" disabled={loadingSettings || sending} onClick={requestSettingsRefresh}><Icon name="sync" size={17}/>{loadingSettings ? "Reading…" : "Refresh"}</button>
      </div>
      {settingsError ? <p className="connection-error" role="alert">{settingsError === "Log in to read device settings." ? <><Link href="/login" className="underline">Log in</Link> to read device settings.</> : settingsError}</p> : deviceSettings ? <p className="connection-note">Last verified: colour {deviceSettings.color.toUpperCase()}, brightness {deviceSettings.brightnessRaw}/255 (about {deviceSettings.brightness}%), dark threshold {deviceSettings.threshold}{deviceSettings.ldrEnabled != null && <>, automatic lighting {deviceSettings.ldrEnabled ? "enabled" : "disabled"}</>}.</p> : <p className="connection-note">Reading device settings…</p>}
    </section>
    <div className="controls-grid">
      <div className="controls-column">
      <section className="card control-card" aria-labelledby="color-title"><div className="card-heading"><span className="icon-tile"><Icon name="palette" size={28}/></span><div><h3 id="color-title">Color Control</h3><p>Choose the light colour</p></div></div><div className="color-preview" style={{ background: color }}><span className="preview-label">Selected colour</span></div><div className="color-picker-row"><label className="picker-label" htmlFor="light-color">Choose colour</label><div className="color-input-wrap"><input id="light-color" type="color" value={color} disabled={sending} onChange={e => { editVersions.current.color++; setColorValue(e.target.value); }}/><code>{color.toUpperCase()}</code></div></div><div className="rgb-values" aria-live="polite">{["R", "G", "B"].map((label, i) => <div key={label}><span>{label}</span><output>{rgb[i]}</output></div>)}</div><button className="button primary apply-button" disabled={sending} onClick={() => void applyColor()}><Icon name="check" size={20}/>{sending ? "Sending…" : "Apply colour"}</button><p className="control-note">Choose a colour, then apply to send your selection.</p></section>
      <section className="card control-card brightness-card" aria-labelledby="brightness-title"><div className="card-heading"><span className="icon-tile"><Icon name="sun" size={29}/></span><div><h3 id="brightness-title">Brightness Control</h3><p>Adjust overall light brightness</p></div></div><div className="brightness-display"><span className="sun-halo"><Icon name="sun" size={38}/></span><output htmlFor="brightness">{brightness}<small>%</small></output><span>Selected brightness</span></div><div className="range-block"><input id="brightness" aria-label="Light brightness" type="range" min="0" max="100" value={brightness} disabled={sending} onChange={e => { editVersions.current.brightness++; setBrightnessValue(Number(e.target.value)); }} style={{ "--range-progress": `${brightness}%` } as CSSProperties}/><div className="range-labels"><span>0%</span><span>100%</span></div></div><button className="button primary apply-button" disabled={sending} onClick={() => void applyBrightness()}><Icon name="check" size={20}/>{sending ? "Sending…" : "Apply brightness"}</button><p className="control-note">Move the slider, then apply to send your selection.</p></section>
      <BatteryStatus/>
      </div>
      <div className="controls-column">
      <section className="card control-card" aria-labelledby="ldr-threshold-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="sensors" size={28}/></span><div><h3 id="ldr-threshold-title">Automatic lighting</h3><p>Choose when the lights turn on</p></div></div>
        <div className="threshold-content">
          <label htmlFor="ldr-threshold" className="threshold-label">When should the lights turn on?</label>
          <p id="threshold-help">Slide left for later (darker), right for earlier (brighter).</p>
          <div className="range-block">
            <input id="ldr-threshold" type="range" min="0" max="3995" step="1" value={ldrThreshold} disabled={sending} aria-describedby="threshold-help threshold-warning" onChange={e => changeThreshold(Number(e.target.value))} style={{ "--range-progress": `${ldrThreshold / 3995 * 100}%` } as CSSProperties}/>
            <div className="range-labels" aria-hidden="true"><span>Darker</span><span>Brighter</span></div>
          </div>
          <p id="threshold-warning" className="threshold-warning" role="status">{ldrThreshold === 0 ? "At this setting, the sensor cannot trigger the lights to turn on." : ldrThreshold === 3995 ? "At this setting, the sensor cannot trigger the lights to turn off." : ""}</p>
          <div className="threshold-save-row">
            <button className="button primary" disabled={sending || loadingSettings} onClick={() => void applyLdrThreshold()}><Icon name="check" size={20}/>{sending ? "Sending…" : "Save dark level"}</button>
            {deviceSettings && ldrThreshold !== deviceSettings.threshold && <span className="threshold-unsaved" role="status">Not saved yet</span>}
          </div>
          {deviceSettings?.ldrEnabled === false && <p className="control-note threshold-mode-warning">Automatic lighting is off. <a href="#enable-automatic-lighting">Turn it on</a> for this to work.</p>}
          <div className="ambient-preview">
            <div className="ambient-preview-heading"><div><h4>Try it out</h4><p>Change the daylight and watch the lights respond.</p></div><span className="ambient-preview-tag">SIMULATION</span></div>
            {deviceSettings ? <>
            <div className="ambient-scene" style={{ background: `linear-gradient(165deg, hsl(220 52% ${12 + daylight * 48}%), hsl(200 70% ${26 + daylight * 58}%))` }}>
              <svg viewBox="0 0 480 210" aria-hidden="true" focusable="false">
                <g opacity={Math.max(0, 1 - daylight * 2)} fill="#fff5c9">
                  <circle cx="69" cy="31" r="2"/><circle cx="147" cy="26" r="1.5"/><circle cx="207" cy="42" r="2"/><circle cx="303" cy="25" r="1.5"/><circle cx="403" cy="48" r="2"/>
                  <path d="M383 18a17 17 0 1 0 19 24 16 16 0 0 1-19-24Z"/>
                </g>
                <g opacity={daylight}>
                  <circle cx="393" cy="37" r="19" fill="#fff2b0"/>
                  <path d="M41 54c2-10 17-11 21-2 6-5 16-1 16 6H35c0-3 2-4 6-4Zm246-24c1-8 12-10 16-3 5-4 13-1 13 5h-34c0-1 2-2 5-2Z" fill="#fff" opacity=".65"/>
                </g>
                <path d="M0 155V126h27v-19h32v24h24v-34h35v34h25v-20h35v25h30v-32h33v31h34v-25h25v20h26v-38h31v39h25v-21h41v25h27v-24h30v44Z" fill="#213b54" opacity=".3"/>
                <path d="M0 144H480M0 169H480M27 144v66m62-66v66m62-66v66m62-66v66m62-66v66m62-66v66m62-66v66m62-66v66" fill="none" stroke="#334a59" strokeWidth="5" opacity=".8"/>
                <path d="M0 185c115-8 336-8 480 0v25H0Z" fill="#344c50"/>
                <path d="M0 65Q120 150 240 65Q360 150 480 65" fill="none" stroke="#253b48" strokeWidth="2.5"/>
                <g className={`ambient-string-lights ${previewLightsActive ? "on" : ""}`}>
                  {[ [60, 97], [120, 108], [180, 97], [240, 65], [300, 97], [360, 108], [420, 97] ].map(([x, y]) => <g key={x}><path d={`M${x} ${y}v5`} stroke="#253b48" strokeWidth="2"/><circle cx={x} cy={y + 9} r="5"/></g>)}
                </g>
                <path d="M55 190c5-25 8-38 9-51m0 29c-12-5-17-13-17-23 13 1 19 8 19 18m0-4c8-13 18-17 26-15-1 11-10 20-26 24m-2-9c-9-7-10-18-6-27 10 5 13 14 9 23" fill="#4a8f72" stroke="#2f6858" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M45 180h42l-5 24H50Z" fill="#c47b5b"/><path d="M42 178h48v6H42Z" fill="#e1a07e"/>
              </svg>
              <span className="ambient-scene-label">YOUR BALCONY</span>
            </div>
            <p className={`ambient-status ${previewLightsActive ? "on" : ""}`} role="status"><span aria-hidden="true"/>Preview: lights {previewLightsActive ? "on" : "off"}</p>
            <label htmlFor="preview-ambient">Simulated daylight</label>
            <div className="range-block">
              <div className="preview-range">
                <input id="preview-ambient" type="range" min="0" max="4095" step="1" value={previewAmbient} aria-label="Simulated daylight; the tick marks the last verified dark level" onChange={e => changePreviewAmbient(Number(e.target.value))} style={{ "--range-progress": `${previewAmbient / 4095 * 100}%` } as CSSProperties}/>
                <span className="preview-range-marker" aria-hidden="true" title="Last verified dark level" style={{ left: `calc(${deviceSettings.threshold / 4095 * 100}% + ${14.5 - 29 * deviceSettings.threshold / 4095}px)` }}/>
              </div>
              <div className="range-labels" aria-hidden="true"><span>Darker</span><span>Brighter</span></div>
            </div>
            <p className="ambient-disclaimer">Only a preview. It doesn&apos;t change your light.</p>
            </> : <p>{loadingSettings ? "Reading the saved level…" : "Select Refresh to load the saved level for the preview."}</p>}
          </div>
          <details className="threshold-details">
            <summary>Advanced details</summary>
            <p>The lights turn off at a slightly brighter level, so they don&apos;t flicker at dusk.</p>
            <p>Selected sensor threshold: <output htmlFor="ldr-threshold">{ldrThreshold}</output> (0–3995). The lights turn off above {ldrThreshold + 100}.</p>
            <p>MQTT topic: <code>esp32/ldr/threshold</code></p>
          </details>
        </div>
      </section>
      <section className="card control-card automation-card" aria-labelledby="automation-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="automation" size={28}/></span><div><h3 id="automation-title">Automatic lighting mode</h3><p>Control whether the light sensor runs your lights</p></div></div>
        <div className="automation-content">
          <p>Enable automatic lighting to turn the strip on when it gets dark and off when it gets brighter.</p>
          <p>Disable it to turn the strip off and keep it off, even when it&apos;s dark.</p>
          <div className="automation-actions">
            <button id="enable-automatic-lighting" className="button primary" disabled={sending || loadingSettings || deviceSettings?.ldrEnabled == null || deviceSettings.ldrEnabled} onClick={() => void applyLdrEnabled(true)}>Enable automatic lighting</button>
            <button className="button subtle" disabled={sending || loadingSettings || deviceSettings?.ldrEnabled == null || !deviceSettings.ldrEnabled} onClick={() => void applyLdrEnabled(false)}>Disable automatic lighting</button>
          </div>
          <p className="automation-note" role="status">{loadingSettings ? "Reading automatic lighting mode…" : deviceSettings?.ldrEnabled == null ? "Automatic lighting mode could not be verified. Select Refresh; older firmware must be updated." : `Last verified mode: ${deviceSettings.ldrEnabled ? "enabled" : "disabled"}. If you change it from another browser or app, select Refresh to see the latest mode.`}</p>
          {automationMessage && <p className={`automation-feedback ${automationMessage.error ? "error" : ""}`} role={automationMessage.error ? "alert" : "status"}>{automationMessage.text}{automationMessage.error && automationMessage.text === "Login required" && <>{" – "}<Link href="/login" className="underline">log in</Link></>}</p>}
        </div>
      </section>
      </div>
    </div>
    {message && <div className={`feedback ${message.error ? "error" : "success"}`} role={message.error ? "alert" : "status"}><Icon name={message.error ? "info" : "check"} size={21}/><span>{message.text}{message.error && message.text === "Login required" && <>{" – "}<Link href="/login" className="underline">log in</Link></>}</span></div>}
  </div>;
}

