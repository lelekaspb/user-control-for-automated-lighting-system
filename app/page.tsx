import Link from "next/link";
import Icon from "./components/Icon";
import { dashboardComponents } from "./dashboard/components";

export default function Home() {
  return <div className="dashboard-content">
    <div className="page-heading">
      <span className="eyebrow">YOUR SYSTEM</span>
      <h2>Home</h2>
      <p>Choose a component to open its dashboard.</p>
    </div>
    <div className="component-grid">
      {dashboardComponents.map(component => <Link
        key={component.id}
        href={{ pathname: "/dashboard", query: { component: component.id } }}
        className="card component-card"
      >
        <div className="card-heading">
          <span className="icon-tile"><Icon name={component.icon} size={28}/></span>
          <div><h3>{component.name}</h3><p>{component.description}</p></div>
        </div>
        <span className="component-card-action">Open dashboard <span aria-hidden="true">&rarr;</span></span>
      </Link>)}
    </div>
  </div>;
}
