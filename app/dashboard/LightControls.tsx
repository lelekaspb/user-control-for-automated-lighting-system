"use client";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import Icon from "../components/Icon";
import Link from "next/link";
import { setBrightness, setColor, setLdrEnabled, setLdrThreshold } from "./actions";
import { simulateLightsOn } from "./thresholdSimulation";

type Connection = "checking" | "connected" | "disconnected" | "unknown";
type ConnectionCheck = { ok: boolean; error?: string };

function isConnectionCheck(value: unknown): value is ConnectionCheck {
  return typeof value === "object" && value !== null &&
    "ok" in value && typeof value.ok === "boolean" &&
    (!("error" in value) || typeof value.error === "string");
}

async function checkMqttConnection(): Promise<ConnectionCheck> {
  const response = await fetch("/api/mqtt-connection", { cache: "no-store" });
  if (!response.ok) throw new Error("Unable to check broker connection.");

  const result: unknown = await response.json();
  if (!isConnectionCheck(result)) {
    throw new Error("Invalid broker connection response.");
  }
  return result;
}

export default function LightControls() {
  const [color, setColorValue] = useState("#ffffff");
  const [brightness, setBrightnessValue] = useState(50);
  const [ldrThreshold, setLdrThresholdValue] = useState(220);
  const [previewAmbient, setPreviewAmbient] = useState(100);
  const [previewLightsOn, setPreviewLightsOn] = useState(true);
  const [sending, setSending] = useState(false);
  const [connection, setConnection] = useState<Connection>("checking");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [automationMessage, setAutomationMessage] = useState<{ text: string; error: boolean } | null>(null);
  const colorInput = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const daylight = previewAmbient / 4095;

  useEffect(() => {
    let active = true;
    checkMqttConnection().then(result => {
      if (!active) return;
      setConnection(result.ok ? "connected" : "disconnected");
      setConnectionError(result.ok ? null : result.error ?? "Connection failed.");
    }).catch(() => {
      if (!active) return;
      setConnection("unknown");
      setConnectionError("Unable to check broker connection. Please retry.");
    });
    return () => { active = false; };
  }, []);

  // Preserve the original native change listener: publish a committed colour
  // selection, while React onChange updates the local preview and RGB values.
  useEffect(() => {
    const input = colorInput.current;
    if (!input) return;
    const send = async () => {
      if (busy.current) return;
      busy.current = true;
      const selectedColor = input.value;
      setColorValue(selectedColor);
      setSending(true);
      setMessage(null);
      try {
        const result = await setColor(selectedColor);
        setConnection(result.ok ? "connected" : "unknown");
        setConnectionError(null);
        setMessage({ error: !result.ok, text: result.ok ? "Colour command published to the broker." : result.error ?? "Colour command failed." });
      } catch {
        setConnection("unknown");
        setMessage({ error: true, text: "The colour request failed. Please try again." });
      } finally { busy.current = false; setSending(false); }
    };
    input.addEventListener("change", send);
    return () => input.removeEventListener("change", send);
  }, []);

  async function applyBrightness() {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setMessage(null);
    try {
      const result = await setBrightness(brightness);
      setConnection(result.ok ? "connected" : "unknown");
      setConnectionError(null);
      setMessage({ error: !result.ok, text: result.ok ? `Brightness command (${brightness}%) published to the broker.` : result.error ?? "Brightness command failed." });
    } catch {
      setConnection("unknown");
      setMessage({ error: true, text: "The brightness request failed. Please try again." });
    } finally { busy.current = false; setSending(false); }
  }
  async function applyLdrThreshold() {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setMessage(null);
    try {
      const result = await setLdrThreshold(ldrThreshold);
      setConnection(result.ok ? "connected" : "unknown");
      setConnectionError(null);
      setMessage({ error: !result.ok, text: result.ok ? "Automatic lighting setting published to the broker." : result.error ?? "Automatic lighting setting failed." });
    } catch {
      setConnection("unknown");
      setMessage({ error: true, text: "The automatic lighting request failed. Please try again." });
    } finally { busy.current = false; setSending(false); }
  }
  async function applyLdrEnabled(enabled: boolean) {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setMessage(null);
    setAutomationMessage({ error: false, text: "Sending request…" });
    try {
      const result = await setLdrEnabled(enabled);
      setConnection(result.ok ? "connected" : "unknown");
      setConnectionError(null);
      setAutomationMessage({
        error: !result.ok,
        text: result.ok ? `${enabled ? "Enable" : "Disable"} command published. Device confirmation is not available.` : result.error ?? "Automatic lighting command failed.",
      });
    } catch {
      setConnection("unknown");
      setAutomationMessage({ error: true, text: "The automatic lighting request failed. Please try again." });
    } finally { busy.current = false; setSending(false); }
  }
  function changeThreshold(value: number) {
    setLdrThresholdValue(value);
    setPreviewLightsOn(previous => simulateLightsOn(previous, previewAmbient, value));
  }
  function changePreviewAmbient(value: number) {
    setPreviewAmbient(value);
    setPreviewLightsOn(previous => simulateLightsOn(previous, value, ldrThreshold));
  }
  async function recheck() {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setConnection("checking");
    setConnectionError(null);
    try {
      const result = await checkMqttConnection();
      setConnection(result.ok ? "connected" : "disconnected");
      setConnectionError(result.ok ? null : result.error ?? "Connection failed.");
    } catch { setConnection("unknown"); setConnectionError("Unable to check broker connection. Please retry."); }
    finally { busy.current = false; setSending(false); }
  }
  return <div className="dashboard-content">
    <div className="page-heading"><div><span className="eyebrow">LIGHTING CONTROL</span><h2>Dashboard</h2><p>Make your balcony feel just right.</p></div></div>
    <section className="card connection-card" aria-labelledby="connection-title"><div className="card-heading"><span className="icon-tile"><Icon name="wifi" size={28}/></span><div><h3 id="connection-title">MQTT Connection</h3><p>Server connection to your lighting broker</p></div></div><div className="connection-actions"><span className={`connection-badge ${connection}`} role="status"><span/>{connection === "connected" ? "Connected · last check" : connection === "checking" ? "Checking connection…" : connection === "disconnected" ? "Disconnected" : "Connection unconfirmed"}</span><button className="button subtle" disabled={sending || connection === "checking"} onClick={() => void recheck()}><Icon name="sync" size={17}/>Recheck</button></div>{connectionError && <p className="connection-error" role="alert">{connectionError}</p>}<p className="connection-note">Broker reachability does not confirm the ESP32 is online or that an LED command was applied.</p></section>
    <div className="controls-grid">
      <section className="card control-card" aria-labelledby="color-title"><div className="card-heading"><span className="icon-tile"><Icon name="palette" size={28}/></span><div><h3 id="color-title">Color Control</h3><p>Choose the light colour (RGB)</p></div></div><div className="color-preview" style={{ background: color }}><span className="preview-label">Selected colour</span></div><div className="color-picker-row"><label className="picker-label" htmlFor="light-color">Choose colour<span>Published when your selection is confirmed</span></label><div className="color-input-wrap"><input ref={colorInput} id="light-color" type="color" value={color} disabled={sending} onChange={e => setColorValue(e.target.value)}/><code>{color.toUpperCase()}</code></div></div><div className="rgb-values" aria-live="polite">{["R", "G", "B"].map((label, i) => <div key={label}><span>{label}</span><output>{rgb[i]}</output></div>)}</div></section>
      <section className="card control-card brightness-card" aria-labelledby="brightness-title"><div className="card-heading"><span className="icon-tile"><Icon name="sun" size={29}/></span><div><h3 id="brightness-title">Brightness Control</h3><p>Adjust overall light brightness</p></div></div><div className="brightness-display"><span className="sun-halo"><Icon name="sun" size={38}/></span><output htmlFor="brightness">{brightness}<small>%</small></output><span>Selected brightness</span></div><div className="range-block"><input id="brightness" aria-label="Light brightness" type="range" min="0" max="100" value={brightness} disabled={sending} onChange={e => setBrightnessValue(Number(e.target.value))} style={{ "--range-progress": `${brightness}%` } as CSSProperties}/><div className="range-labels"><span>0%</span><span>100%</span></div></div><button className="button primary apply-button" disabled={sending} onClick={() => void applyBrightness()}><Icon name="check" size={20}/>{sending ? "Sending…" : "Apply brightness"}</button><p className="control-note">Move the slider, then apply to send your selection.</p></section>
      <section className="card control-card" aria-labelledby="ldr-threshold-title">
        <div className="card-heading"><span className="icon-tile"><Icon name="sensors" size={28}/></span><div><h3 id="ldr-threshold-title">Automatic lighting</h3><p>Choose when the lights turn on</p></div></div>
        <div className="threshold-content">
          <label htmlFor="ldr-threshold" className="threshold-label">How dark should it be?</label>
          <p id="threshold-help">Move left to wait until it&apos;s darker; move right to turn the lights on when it&apos;s brighter.</p>
          <div className="range-block">
            <input id="ldr-threshold" type="range" min="0" max="3995" step="1" value={ldrThreshold} disabled={sending} aria-describedby="threshold-help threshold-warning" onChange={e => changeThreshold(Number(e.target.value))} style={{ "--range-progress": `${ldrThreshold / 3995 * 100}%` } as CSSProperties}/>
            <div className="range-labels" aria-hidden="true"><span>Darker</span><span>Brighter</span></div>
          </div>
          <p id="threshold-warning" className="threshold-warning" role="status">{ldrThreshold === 0 ? "At this setting, the sensor cannot trigger the lights to turn on." : ldrThreshold === 3995 ? "At this setting, the sensor cannot trigger the lights to turn off." : ""}</p>
          <div className="ambient-preview">
            <div className="ambient-preview-heading"><div><h4>Try it out</h4><p>Change the daylight and watch the lights respond.</p></div><span className="ambient-preview-tag">SIMULATION</span></div>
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
                <g className={`ambient-string-lights ${previewLightsOn ? "on" : ""}`}>
                  {[ [60, 97], [120, 108], [180, 97], [240, 65], [300, 97], [360, 108], [420, 97] ].map(([x, y]) => <g key={x}><path d={`M${x} ${y}v5`} stroke="#253b48" strokeWidth="2"/><circle cx={x} cy={y + 9} r="5"/></g>)}
                </g>
                <path d="M55 190c5-25 8-38 9-51m0 29c-12-5-17-13-17-23 13 1 19 8 19 18m0-4c8-13 18-17 26-15-1 11-10 20-26 24m-2-9c-9-7-10-18-6-27 10 5 13 14 9 23" fill="#4a8f72" stroke="#2f6858" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M45 180h42l-5 24H50Z" fill="#c47b5b"/><path d="M42 178h48v6H42Z" fill="#e1a07e"/>
              </svg>
              <span className="ambient-scene-label">YOUR BALCONY</span>
            </div>
            <p className={`ambient-status ${previewLightsOn ? "on" : ""}`} role="status"><span aria-hidden="true"/>Preview: lights {previewLightsOn ? "on" : "off"}</p>
            <label htmlFor="preview-ambient">Simulated daylight</label>
            <div className="range-block">
              <input id="preview-ambient" type="range" min="0" max="4095" step="1" value={previewAmbient} onChange={e => changePreviewAmbient(Number(e.target.value))} style={{ "--range-progress": `${previewAmbient / 4095 * 100}%` } as CSSProperties}/>
              <div className="range-labels" aria-hidden="true"><span>Darker</span><span>Brighter</span></div>
            </div>
            <p className="ambient-disclaimer">Illustration only; not a live sensor reading. Assumes automatic lighting is enabled. Moving this slider does not control your device.</p>
          </div>
          <button className="button primary apply-button" disabled={sending} onClick={() => void applyLdrThreshold()}><Icon name="check" size={20}/>{sending ? "Sending…" : "Apply setting"}</button>
          <p className="control-note">The lights turn off at a slightly brighter level to prevent flickering. Automatic lighting must be enabled.</p>
          <p className="control-note">This selection is not read from the device and may differ from its current setting.</p>
          <details className="threshold-details">
            <summary>Advanced details</summary>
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
            <button className="button primary" disabled={sending} onClick={() => void applyLdrEnabled(true)}>Enable automatic lighting</button>
            <button className="button subtle" disabled={sending} onClick={() => void applyLdrEnabled(false)}>Disable automatic lighting</button>
          </div>
          <p className="automation-note">The current device setting is not available in the dashboard. The device may return to its startup setting after a restart.</p>
          {automationMessage && <p className={`automation-feedback ${automationMessage.error ? "error" : ""}`} role={automationMessage.error ? "alert" : "status"}>{automationMessage.text}{automationMessage.error && automationMessage.text === "Login required" && <>{" – "}<Link href="/login" className="underline">log in</Link></>}</p>}
        </div>
      </section>
    </div>
    {message && <div className={`feedback ${message.error ? "error" : "success"}`} role={message.error ? "alert" : "status"}><Icon name={message.error ? "info" : "check"} size={21}/><span>{message.text}{message.error && message.text === "Login required" && <>{" – "}<Link href="/login" className="underline">log in</Link></>}{!message.error && <small> Device confirmation is not available.</small>}</span></div>}
  </div>;
}

