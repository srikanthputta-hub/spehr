import type { FacilityStats } from "./selectors";
import { int, pct, plural } from "./format";

/**
 * Every rule behind "Act now", "Watch" and the Needs attention list. "Act now" was set by the owner on 21 Dec 2026:
 * more than 80% of a facility's patients past target discharge, or 95% bed occupancy.
 */
export const THRESHOLDS = {
  pastTarget: { act: 0.8, watch: 0.55 }, // above
  occupancy: { act: 0.95, watch: 0.9 }, // at or above
  unspecifiedDx: { watch: 0.5 }, // above
  /** Alerts close by themselves in about a minute, so a few waiting is normal. */
  alertsWaiting: { watch: 3 }, // above
} as const;

export type Level = "act" | "watch" | "steady";
export const LEVEL_LABEL: Record<Level, string> = {
  act: "Act now",
  watch: "Watch",
  steady: "Steady",
};

const pastTargetLevel = (s: FacilityStats): Level =>
  s.lateShare > THRESHOLDS.pastTarget.act
    ? "act"
    : s.lateShare > THRESHOLDS.pastTarget.watch
      ? "watch"
      : "steady";
const occupancyLevel = (s: FacilityStats): Level =>
  s.occupancy >= THRESHOLDS.occupancy.act
    ? "act"
    : s.occupancy >= THRESHOLDS.occupancy.watch
      ? "watch"
      : "steady";

const RANK: Record<Level, number> = { act: 0, watch: 1, steady: 2 };
export function facilityLevel(s: FacilityStats): Level {
  const a = pastTargetLevel(s);
  const b = occupancyLevel(s);
  return RANK[a] <= RANK[b] ? a : b;
}

export type AttentionItem = {
  id: string;
  level: Level;
  title: string;
  detail: string;
  /** Where "View" goes: the patient list, or the page that explains the figure. */
  go?: { to: "patients"; fac: FacilityStats["key"][] } | { to: "flow" | "quality" };
};

const list = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * `stats`: the facilities in the current filter. `free` counts beds not occupied by an admitted patient.
 * `alerts.period`: what `raised` really covers, "last 24 hours" or "since 20:10 UTC".
 */
export function attentionItems(
  stats: FacilityStats[],
  alerts: { open: number; raised: number; period?: string },
  win: number,
): AttentionItem[] {
  const out: AttentionItem[] = [];

  for (const level of ["act", "watch"] as const) {
    const hit = stats
      .filter((s) => pastTargetLevel(s) === level)
      .sort((a, b) => b.lateShare - a.lateShare);
    if (hit.length) {
      const limit = pct(THRESHOLDS.pastTarget[level], 1);
      out.push({
        id: `late-${level}`,
        level,
        title:
          hit.length === 1
            ? `${hit[0].name}: ${hit[0].late} of ${hit[0].census} patients past target discharge`
            : `${hit.length} facilities have over ${limit} of patients past target discharge`,
        detail:
          hit.length === 1
            ? `${hit[0].free} of ${hit[0].beds} beds not occupied. The simulation discharges patients every 15 minutes.`
            : `${hit.map((s) => `${s.short} ${s.late} of ${s.census}`).join(", ")}.`,
        go: { to: "patients", fac: hit.map((s) => s.key) },
      });
    }
    const full = stats
      .filter((s) => occupancyLevel(s) === level)
      .sort((a, b) => b.occupancy - a.occupancy);
    if (full.length) {
      const roomy = [...stats].sort((a, b) => b.free - a.free)[0];
      out.push({
        id: `full-${level}`,
        level,
        title: `${list(full.map((s) => s.short))} at or above ${pct(THRESHOLDS.occupancy[level], 1)} occupancy`,
        detail:
          `Beds not occupied: ${full.map((s) => `${s.short} ${s.free}`).join(", ")}.` +
          (full.includes(roomy) ? "" : ` ${roomy.short} has ${roomy.free}.`),
        go: { to: "flow" },
      });
    }
  }

  const inv = stats.reduce((n, s) => n + s.invoices, 0);
  const r69 = stats.reduce((n, s) => n + s.r69, 0);
  if (inv > 0 && r69 / inv > THRESHOLDS.unspecifiedDx.watch) {
    out.push({
      id: "r69",
      level: "watch",
      title: `${pct(r69, inv)} of invoices carry an unspecified diagnosis`,
      detail: `${int(r69)} of ${int(inv)} in ${win} hours are coded R69, Illness, unspecified.`,
      go: { to: "quality" },
    });
  }

  const period = (alerts.period ?? "last 24 hours").replace(/^last/, "in the last");
  const raised = `${plural(alerts.raised, "alert")} raised ${period}.`;
  if (alerts.open > THRESHOLDS.alertsWaiting.watch) {
    out.push({
      id: "alerts",
      level: "watch",
      title: `${plural(alerts.open, "safety alert")} waiting for review`,
      detail: raised,
      go: { to: "quality" },
    });
  } else {
    out.push({
      id: "alerts",
      level: "steady",
      title:
        alerts.open > 0
          ? `${plural(alerts.open, "safety alert")} waiting for review`
          : alerts.raised > 0
            ? "Every safety alert is resolved"
            : "No safety alerts",
      detail: raised,
      go: { to: "quality" },
    });
  }
  return out.sort((a, b) => RANK[a.level] - RANK[b.level]);
}
