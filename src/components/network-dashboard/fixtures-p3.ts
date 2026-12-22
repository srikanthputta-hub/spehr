/**
 * Test and screenshot data for the 7 and 30-day windows. Made up by a fixed formula, unlike the phase 1 and 2 copies of
 * the live network: no 7 days of real history existed when this was written. Not imported by the app.
 */
import type { DimHistory, History, HistoryPoint } from "./history";
import { FACILITIES } from "./tokens";

const HOUR = 3_600_000;
const END = Date.parse("2026-12-28T00:00:00.000Z");

/** `spanHours` of history, up to 28 Dec 2026 00:00 UTC, in buckets of `step` hours. */
export function makeHistory(days: number, spanHours: number, step: number, prior = false): History {
  const from = END - spanHours * HOUR;
  const points: HistoryPoint[] = [];
  const size = step * HOUR;
  for (let t = Math.floor(from / size) * size; t < END; t += size) {
    const hrs = Math.min(step, (t + size - from) / HOUR);
    FACILITIES.forEach((x, i) => {
      const wave = Math.sin(t / (HOUR * 7) + i * 1.7) + Math.sin(t / (HOUR * 61) + i);
      const many = (perHour: number) => Math.max(0, Math.round(perHour * hrs * (1 + wave / 5)));
      const dis = many(2.5);
      const census = Math.round((16.5 + wave * 1.4) * 10) / 10;
      points.push({
        t: new Date(t).toISOString(),
        fac: x.name,
        hrs,
        census: step === 1 ? Math.round(census) : census,
        census_max: Math.ceil(census),
        beds: 20,
        occupied: census,
        overdue: Math.round(census * (0.5 + wave / 12) * 10) / 10,
        ar_open: Math.round(11_000 + wave * 1500),
        alerts_open: i % 2,
        adm: many(2.55),
        recall: many(0.6),
        dis,
        los_sum: Math.round(dis * (6.5 + wave / 4) * 10) / 10,
        inv: dis,
        billed: Math.round(dis * (1080 + wave * 60)),
        collected: Math.round(dis * 1010),
        r69: Math.round(dis * (0.45 + i * 0.05)),
        med: many(4.7),
        lab: many(2.3),
        rad: many(1.4),
        critical: many(0.15),
        alerts: many(0.6),
      });
    });
  }
  return {
    as_of: new Date(END + 9 * 60_000).toISOString(),
    days,
    from: new Date(from).toISOString(),
    to: new Date(END).toISOString(),
    hours: spanHours,
    approx_hours: spanHours < days * 24 ? 24 : 0,
    step,
    points,
    prior: prior
      ? FACILITIES.map((x) => ({
          fac: x.name,
          hrs: days * 24,
          adm: 380,
          dis: 400,
          billed: 460_000,
          med: 800,
          lab: 380,
          rad: 230,
          alerts: 110,
        }))
      : [],
  };
}

export const fixtureHistory7 = makeHistory(7, 168, 6, true);
/** What the live database looked like the day the snapshots began. */
export const fixtureHistoryShort = makeHistory(7, 27, 1);

const KEYS: Record<string, [string, number][]> = {
  department: [
    ["Cardiology", 11],
    ["Pulmonology", 11],
    ["Oncology", 9],
    ["Family Medicine", 8],
    ["Orthopedic Surgery", 7],
    ["Neurology", 7],
    ["Gastroenterology", 6],
    ["Emergency", 5],
    ["Neurosurgery", 3],
    ["Not recorded", 2],
  ],
  payer: [
    ["Kaiser Permanente", 13],
    ["Aetna", 11],
    ["Medicare", 10],
    ["Cigna", 9],
    ["UnitedHealthcare", 9],
    ["Humana", 7],
    ["Medicaid", 6],
    ["Blue Cross Blue Shield", 5],
  ],
};
const RULES: [string, number][] = [
  ["rule3-high-acuity", 34],
  ["rule1-drug-allergy", 21],
  ["rule4-sepsis", 14],
  ["rule2-anticoag-bleed", 9],
  ["rule8-qt-prolongation", 5],
];
const CHARGES: [string, number][] = [
  ["room", 165_000],
  ["nursing", 62_000],
  ["advanced_imaging", 58_000],
  ["consultation", 51_000],
  ["medication", 30_000],
  ["lab", 21_000],
];
export const fixtureDims: DimHistory = {
  as_of: fixtureHistory7.as_of,
  days: 7,
  first_day: "2026-12-21",
  last_day: "2026-12-27",
  days_covered: 7,
  rows: FACILITIES.flatMap((x, i) => [
    ...(["department", "payer"] as const).flatMap((dim) =>
      KEYS[dim].map(([key, n], k) => ({
        dim,
        key,
        fac: x.name,
        m: {
          admissions: n * 6 + ((i + k) % 5),
          discharges: n * 6,
          invoices: n * 6,
          billed: n * 6 * (1000 + k * 45),
        },
      })),
    ),
    ...RULES.map(([key, n], k) => ({
      dim: "alert_rule" as const,
      key,
      fac: x.name,
      m: { alerts: n + ((i * 3 + k) % 7) },
    })),
    ...CHARGES.map(([key, n]) => ({
      dim: "charge_category" as const,
      key,
      fac: x.name,
      m: { amount: n + i * 1500 },
    })),
  ]),
};
export const fixtureNoDims: DimHistory = {
  ...fixtureDims,
  first_day: null,
  last_day: null,
  days_covered: 0,
  rows: [],
};
