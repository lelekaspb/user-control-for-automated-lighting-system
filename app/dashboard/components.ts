import type { ComponentType } from "react";
import type { IconName } from "../components/Icon";
import LightControls from "./LightControls";

type DashboardComponent = {
  id: string;
  name: string;
  description: string;
  icon: IconName;
  Dashboard: ComponentType;
};

export const DEFAULT_COMPONENT_ID = "lighting";

export const dashboardComponents: DashboardComponent[] = [
  {
    id: "lighting",
    name: "LED lighting",
    description: "Adjust your lights and automatic lighting settings.",
    icon: "bulb",
    Dashboard: LightControls,
  },
];

export function getDashboardComponent(id: string) {
  return dashboardComponents.find(component => component.id === id);
}
