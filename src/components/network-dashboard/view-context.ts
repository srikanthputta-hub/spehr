import { createContext } from "react";
import type { ViewMode } from "@/lib/network-dashboard-search";
import { slug } from "./export";

/** Which dashboard is open, and the way from a chart to its table. `openTable` is null where no link is wanted. */
export const ViewContext = createContext<{
  view: ViewMode;
  openTable: ((title: string) => void) | null;
}>({ view: "info", openTable: null });

/** DOM id of the card with this title; a chart finds its table by it. */
export const cardId = (title: string) => `nd-card-${slug(title)}`;
