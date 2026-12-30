import { useEffect, useState } from "react";

export type SendOutcome = "ok" | "err";
type Outcomes = Record<string, SendOutcome>;

/** Shared with the background exchange (hooks/useBackgroundFhirSync), which writes it and announces each result. */
const KEY = "fhir.pushedMrns";
const SENT = "spehr:fhir-pushed";

function stored(): Outcomes {
  try {
    return (JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Outcomes | null) ?? {};
  } catch {
    return {};
  }
}

/** Remembers how sending one patient's record ended, and tells every screen that shows it. */
export function recordSend(mrn: string, outcome: SendOutcome) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...stored(), [mrn]: outcome }));
  } catch {
    /* storage blocked: the open screens still hear about it */
  }
  window.dispatchEvent(new CustomEvent(SENT, { detail: { mrn, outcome } }));
}

/** How the last send of each patient's record ended, as far as this browser knows; null until that has been read. */
export function useSendOutcomes(): Outcomes | null {
  const [outcomes, setOutcomes] = useState<Outcomes | null>(null);
  useEffect(() => {
    setOutcomes(stored());
    const onSent = (e: Event) => {
      const { mrn, outcome } = (e as CustomEvent<{ mrn: string; outcome: SendOutcome }>).detail;
      if (mrn) setOutcomes((all) => ({ ...all, [mrn]: outcome }));
    };
    window.addEventListener(SENT, onSent);
    return () => window.removeEventListener(SENT, onSent);
  }, []);
  return outcomes;
}
