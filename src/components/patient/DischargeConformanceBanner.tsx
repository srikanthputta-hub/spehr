import { useEffect, useState } from "react";
import { DismissButton } from "@/components/patient/ClinicalTriggersBanner";
import { toastWithUndo } from "@/components/worklists/undo-toast";

type State = { count: number; at: string; dismissed: boolean } | null;

function keyFor(mrn: string) {
  return `spehr.discharge.conformance.${mrn}`;
}

function read(mrn: string): State {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(keyFor(mrn));
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (typeof j?.count !== "number") return null;
    return { count: j.count, at: String(j.at ?? ""), dismissed: !!j.dismissed };
  } catch {
    return null;
  }
}

export default function DischargeConformanceBanner({ mrn }: { mrn: string }) {
  const [state, setState] = useState<State>(() => read(mrn));

  useEffect(() => {
    setState(read(mrn));
    const onEvt = (e: Event) => {
      const detailMrn = (e as CustomEvent).detail?.mrn;
      if (!detailMrn || detailMrn === mrn) setState(read(mrn));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === keyFor(mrn)) setState(read(mrn));
    };
    window.addEventListener("spehr:conformance", onEvt as EventListener);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("spehr:conformance", onEvt as EventListener);
      window.removeEventListener("storage", onStorage);
    };
  }, [mrn]);

  if (!state || state.dismissed || state.count <= 0) return null;

  const setHidden = (dismissed: boolean) => {
    try {
      window.localStorage.setItem(keyFor(mrn), JSON.stringify({ ...state, dismissed }));
    } catch {
      /* noop */
    }
    // The banner on screen may belong to another patient by the time of an undo; the listener checks the MRN.
    window.dispatchEvent(new CustomEvent("spehr:conformance", { detail: { mrn } }));
  };
  const dismiss = () => {
    setHidden(true);
    toastWithUndo("Code warning dismissed", () => setHidden(false));
  };

  return (
    <div className="flex items-center gap-2 border-b border-l-[3px] border-line border-l-warning bg-warning-soft px-3 py-0.5 text-sm text-ink">
      <p className="min-w-0 flex-1">
        <strong>
          {state.count} code{state.count === 1 ? " does" : "s do"} not conform.
        </strong>{" "}
        Review before sharing outside the hospital.
      </p>
      <DismissButton label="Dismiss conformance warning" onClick={dismiss} />
    </div>
  );
}
