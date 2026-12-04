import { Suspense } from "react";
import { notFound } from "next/navigation";
import { RememberDashboard } from "../components/DashboardShell";
import { DEFAULT_COMPONENT_ID, getDashboardComponent } from "./components";

type DashboardSearchParams = Promise<{ component?: string | string[] }>;

async function SelectedDashboard({ searchParams }: { searchParams: DashboardSearchParams }) {
  const { component } = await searchParams;
  if (Array.isArray(component)) notFound();
  const selected = getDashboardComponent(component ?? DEFAULT_COMPONENT_ID);
  if (!selected) notFound();
  const Dashboard = selected.Dashboard;
  return <><RememberDashboard id={selected.id}/><Dashboard/></>;
}

export default function DashboardPage({ searchParams }: { searchParams: DashboardSearchParams }) {
  return <Suspense fallback={<p role="status">Loading dashboard...</p>}>
    <SelectedDashboard searchParams={searchParams}/>
  </Suspense>;
}
