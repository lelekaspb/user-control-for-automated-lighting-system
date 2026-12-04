"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import Icon, { type IconName } from "./Icon";

type DashboardOption = { id: string; name: string; icon: IconName };
const LAST_DASHBOARD_KEY = "balconylight:last-dashboard";
let lastId: string | null = null;
let historyInitialized = false;
const historyListeners = new Set<() => void>();

function subscribeToHistory(listener: () => void) {
  historyListeners.add(listener);
  if (!historyInitialized) {
    historyInitialized = true;
    try {
      lastId = window.localStorage.getItem(LAST_DASHBOARD_KEY);
    } catch (error) {
      console.warn("Could not read the last opened dashboard from this browser.", error);
    }
  }
  function onStorage(event: StorageEvent) {
    if (event.key === LAST_DASHBOARD_KEY || event.key === null) {
      lastId = event.newValue;
      listener();
    }
  }
  window.addEventListener("storage", onStorage);
  return () => {
    historyListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getHistorySnapshot() { return lastId; }
function getServerHistorySnapshot() { return null; }

export function RememberDashboard({ id }: { id: string }) {
  useEffect(() => {
    historyInitialized = true;
    lastId = id;
    try {
      window.localStorage.setItem(LAST_DASHBOARD_KEY, id);
    } catch (error) {
      console.warn("Could not save the last opened dashboard in this browser.", error);
    }
    historyListeners.forEach(listener => listener());
  }, [id]);
  return null;
}

export default function DashboardShell({
  children,
  authNav,
  components,
}: {
  children: React.ReactNode;
  authNav: React.ReactNode;
  components: DashboardOption[];
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const savedId = useSyncExternalStore(subscribeToHistory, getHistorySnapshot, getServerHistorySnapshot);
  const last = components.find(component => component.id === savedId);
  const navigation: { key: string; label: string; href: string; icon: IconName; active: boolean }[] = [
    { key: "home", label: "Home", href: "/", icon: "home", active: pathname === "/" },
    { key: "dashboard", label: last ? `Last opened: ${last.name}` : "Choose a component", href: last ? `/dashboard?component=${encodeURIComponent(last.id)}` : "/", icon: last?.icon ?? "bulb", active: pathname === "/dashboard" },
    { key: "settings", label: "Settings", href: "/settings", icon: "settings", active: pathname === "/settings" },
  ];

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <div className="mobile-bar"><Link href="/dashboard" className="brand"><Icon name="leaf"/>BalconyLight</Link><button className="menu-button" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen(!open)}><Icon name={open ? "close" : "menu"}/></button></div>
    {open && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setOpen(false)}/>}
    <aside id="sidebar" className={`sidebar ${open ? "is-open" : ""}`}>
      <Link href="/dashboard" className="brand" onClick={() => setOpen(false)}><Icon name="leaf" size={35}/>BalconyLight</Link>
      <nav aria-label="Main navigation">{navigation.map(item => <Link key={item.key} href={item.href} aria-current={item.active ? "page" : undefined} className={`nav-item ${item.active ? "active" : ""}`} onClick={() => setOpen(false)}><Icon name={item.icon}/><span>{item.label}</span></Link>)}</nav>
      <nav className="sidebar-account" aria-label="Account">{authNav}</nav>
      <div className="university"><Icon name="school" size={30}/><div><strong>University Project</strong><small>IoT · Solar · Smart Lighting</small></div></div>
    </aside>
    <div className="workspace"><header className="hero"><h1><Icon name="leaf" size={48}/>BalconyLight</h1><p>Smart off-grid balcony lighting control</p></header><main id="main-content" className="main-content">{children}</main><footer className="footer"><Icon name="leaf" size={20}/><strong>BalconyLight</strong><span>University IoT Project</span></footer></div>
  </div>;
}
