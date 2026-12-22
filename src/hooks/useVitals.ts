import { useEffect, useMemo, useState } from "react";
import { useAutomationEnabled } from "@/hooks/useAutomationEnabled";
import { vitalsAt, type VitalsPatient, type VitalsReading } from "@/lib/vitals";

const LIVE_MS = 4_000;
const PAUSED_MS = 5 * 60_000;

/**
 * The shared vitals clock. Every view rounds the time to the same step, so two views open together show the same
 * reading. With automation off the step is five minutes instead of four seconds.
 */
export function useVitalsClock(): number {
  const step = useAutomationEnabled() ? LIVE_MS : PAUSED_MS;
  const round = () => Math.floor(Date.now() / step) * step;
  const [now, setNow] = useState(round);
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / step) * step);
    tick();
    const id = setInterval(tick, 1_000);
    return () => clearInterval(id);
  }, [step]);
  return now;
}

/** The current reading for one patient; null until the patient has loaded. */
export function useCurrentVitals(p: VitalsPatient | null | undefined): VitalsReading | null {
  const now = useVitalsClock();
  return useMemo(() => currentVitals(p, now), [p, now]);
}

/** The reading a view shows at clock time `now`. A patient admitted within the current step reads as at admission. */
export function currentVitals(
  p: VitalsPatient | null | undefined,
  now: number,
): VitalsReading | null {
  const admitted = p?.admission_time ? Date.parse(p.admission_time) : NaN;
  return vitalsAt(p, Number.isNaN(admitted) ? now : Math.max(now, admitted));
}
