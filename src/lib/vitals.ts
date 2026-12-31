/**
 * The one source of vital signs for the boards and the chart.
 *
 * `vitalsAt(patient, time)` is a pure function: the same patient at the same time gives the same reading in every
 * view and every browser, so the nursing board, the telemetry strip, "Vitals: current" and the flowsheet cannot
 * disagree. Readings sit around the typical values for the patient's diagnosis scenario (or around the stored values
 * when the server-side simulation has written a full set) and vary smoothly with time.
 *
 * `patients.hr`, `bp_systolic`, `spo2` and `temp_f` have column defaults (80, 120/80, 98, 98.6). They are only trusted
 * when `rr` and `temp`, which have no default, are present too.
 *
 * No reading exists without a patient or before admission: the functions return null, and null is never flagged.
 */
import { careProfileFor, type Presentation } from "./clinical-scenarios";
import { hashString } from "./medical-staff";

export interface VitalsPatient extends Presentation {
  mrn: string;
  admission_time?: string | null;
  hr?: number | null;
  bp_systolic?: number | null;
  bp_diastolic?: number | null;
  spo2?: number | null;
  rr?: number | null;
  /** Fahrenheit. */
  temp?: number | null;
}

export interface VitalsReading {
  hr: number;
  sys: number;
  dia: number;
  spo2: number;
  rr: number;
  tempF: number;
  /** ISO time of the reading, never before admission. */
  at: string;
}

export type VitalKey = "hr" | "bp" | "spo2" | "rr" | "temp";
export type VitalFlag = "critical-low" | "low" | "normal" | "high" | "critical-high";
type Numbers = Omit<VitalsReading, "at">;

export const VITAL_INFO: Record<VitalKey, { label: string; unit: string; range: string }> = {
  hr: { label: "Pulse", unit: "bpm", range: "60–100" },
  bp: { label: "BP", unit: "mmHg", range: "90–129 / 60–79" },
  spo2: { label: "SpO₂", unit: "%", range: "95–100" },
  rr: { label: "Resp", unit: "/min", range: "12–20" },
  temp: { label: "Temp", unit: "°F", range: "97.0–100.4" },
};

export const fToC = (f: number) => Math.round(((f - 32) / 1.8) * 10) / 10;

/** Plus or minus how much each value moves around the patient's own baseline. */
const SWING: Numbers = { hr: 4, sys: 5, dia: 3, spo2: 1, rr: 1, tempF: 0.2 };
/** Fixed difference between patients with the same diagnosis. */
const SPREAD: Numbers = { hr: 6, sys: 6, dia: 4, spo2: 0, rr: 1, tempF: 0.2 };
const LIMITS: Record<keyof Numbers, [number, number]> = {
  hr: [30, 200],
  sys: [60, 240],
  dia: [30, 150],
  spo2: [70, 100],
  rr: [6, 45],
  tempF: [92, 106],
};

/** -1 to 1, fixed for a key. */
const unit = (key: string) => (hashString(key) % 2001) / 1000 - 1;

/** Smooth noise from -1 to 1: hashed points `periodMs` apart, eased between. */
function wave(key: string, t: number, periodMs: number): number {
  const x = t / periodMs;
  const i = Math.floor(x);
  const f = x - i;
  const e = f * f * (3 - 2 * f);
  return unit(`${key}|${i}`) * (1 - e) + unit(`${key}|${i + 1}`) * e;
}

function baseline(p: VitalsPatient): Numbers {
  const stored = [p.hr, p.bp_systolic, p.bp_diastolic, p.spo2, p.rr, p.temp].map((v) =>
    v == null ? NaN : Number(v),
  );
  if (stored.every((v) => Number.isFinite(v) && v > 0)) {
    const [hr, sys, dia, spo2, rr, tempF] = stored;
    return { hr, sys, dia, spo2, rr, tempF };
  }
  const v = careProfileFor(p).vitals;
  const out = { ...v };
  for (const k of Object.keys(out) as Array<keyof Numbers>)
    out[k] = v[k] + SPREAD[k] * unit(`${p.mrn}|${k}|base`);
  return out;
}

const admittedAt = (p: VitalsPatient): number | null => {
  const t = p.admission_time ? Date.parse(p.admission_time) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** The reading at `time`, or null when the patient has not loaded or was not admitted yet. */
export function vitalsAt(p: VitalsPatient | null | undefined, time: number): VitalsReading | null {
  if (!p?.mrn) return null;
  const admitted = admittedAt(p);
  if (admitted != null && time < admitted) return null;
  const base = baseline(p);
  const out = {} as Numbers;
  for (const k of Object.keys(SWING) as Array<keyof Numbers>) {
    const key = `${p.mrn}|${k}`;
    const noise = 0.65 * wave(`${key}|slow`, time, 40 * 60_000) + 0.35 * wave(key, time, 45_000);
    const v = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], base[k] + SWING[k] * noise));
    out[k] = k === "tempF" ? Math.round(v * 10) / 10 : Math.round(v);
  }
  return { ...out, at: new Date(time).toISOString() };
}

const HOUR = 3_600_000;

/**
 * The time of the last reading at `now`: vital signs are taken on the hour, and once at admission. Null before the
 * patient arrives.
 */
function lastReadingAt(p: VitalsPatient, now: number): number | null {
  const admitted = admittedAt(p);
  if (admitted === null) return Math.floor(now / HOUR) * HOUR;
  return now < admitted ? null : Math.max(admitted, Math.floor(now / HOUR) * HOUR);
}

/** The last hourly reading, with its own time. This is what every screen shows as the latest vital signs. */
export function lastVitals(p: VitalsPatient | null | undefined, now: number): VitalsReading | null {
  const at = p?.mrn ? lastReadingAt(p, now) : null;
  return at === null ? null : vitalsAt(p, at);
}

/** Flowsheet columns, oldest first: hourly readings ending at the last one, starting no earlier than admission. */
export function vitalsTrend(p: VitalsPatient, now: number, hours = 3): VitalsReading[] {
  const admitted = admittedAt(p);
  const last = lastReadingAt(p, now);
  if (last === null) return [];
  const hour = Math.floor(now / HOUR) * HOUR;
  const times: number[] = [];
  for (let i = hours; i >= 1; i--) times.push(hour - i * HOUR);
  const kept = admitted == null ? times : times.filter((t) => t > admitted);
  // A short stay starts with the admission reading instead of a reading from before the patient arrived.
  if (admitted != null && kept.length < times.length && admitted < last) kept.unshift(admitted);
  return [...kept, last].map((t) => vitalsAt(p, t)).filter((r): r is VitalsReading => r !== null);
}

const band = (v: number, critLow: number, low: number, high: number, critHigh: number) =>
  v < critLow
    ? "critical-low"
    : v < low
      ? "low"
      : v > critHigh
        ? "critical-high"
        : v > high
          ? "high"
          : "normal";

/** ACC/AHA blood pressure category. Only stage 1 and above is marked; "elevated" is 120–129 with diastolic below 80. */
export type BpCategory = "low" | "normal" | "elevated" | "stage1" | "stage2" | "crisis";
export function bpCategory(sys: number, dia: number): BpCategory {
  if (sys > 180 || dia > 120) return "crisis";
  if (sys < 90) return "low";
  if (sys >= 140 || dia >= 90) return "stage2";
  if (sys >= 130 || dia >= 80) return "stage1";
  return sys >= 120 ? "elevated" : "normal";
}

/** Flag for one vital sign; null when there is no reading. */
export function vitalFlag(r: VitalsReading | null | undefined, k: VitalKey): VitalFlag | null {
  if (!r) return null;
  switch (k) {
    case "hr":
      return band(r.hr, 40, 60, 100, 130);
    case "spo2":
      return band(r.spo2, 90, 95, 100, 100);
    case "rr":
      return band(r.rr, 9, 12, 20, 29);
    case "temp":
      return band(r.tempF, 95, 97, 100.4, 104);
    case "bp": {
      const c = bpCategory(r.sys, r.dia);
      if (c === "crisis") return "critical-high";
      if (c === "low") return "critical-low";
      if (c === "stage1" || c === "stage2") return "high";
      return r.dia < 60 ? "low" : "normal";
    }
  }
}

/** Text shown beside a value, so the meaning never depends on colour. */
export const FLAG_TEXT: Record<VitalFlag, string> = {
  "critical-low": "L critical",
  low: "L",
  normal: "",
  high: "H",
  "critical-high": "H critical",
};

export function vitalValue(r: VitalsReading, k: VitalKey): string {
  if (k === "bp") return `${r.sys}/${r.dia}`;
  if (k === "temp") return r.tempF.toFixed(1);
  return String(r[k]);
}
