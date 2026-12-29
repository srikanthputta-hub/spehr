import { useEffect, useState } from "react";

const STEP_MS = 60_000;
const minute = () => Math.floor(Date.now() / STEP_MS) * STEP_MS;

/**
 * The time vital signs are read at, to the minute, the same for every view. The readings themselves are hourly
 * (lastVitals), so between two hours nothing on screen changes.
 */
export function useVitalsClock(): number {
  const [now, setNow] = useState(minute);
  useEffect(() => {
    const id = setInterval(() => setNow(minute()), 1_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
