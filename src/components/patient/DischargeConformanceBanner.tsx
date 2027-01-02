import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { DismissButton } from "@/components/patient/DismissButton";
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
    <div className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning-soft px-3 py-2 text-[max(0.75rem,11px)] text-foreground">
      <AlertTriangle className="mt-0.5 h-4 w-4 flex-none text-warning" />
      <div className="flex-1">
        <span className="font-semibold">
          ⚠ {state.count} non-conformant code{state.count === 1 ? "" : "s"} detected
        </span>
        <span className="ml-1">— review before sharing externally.</span>
      </div>
      <DismissButton onClick={dismiss} label="Dismiss conformance warning" />
    </div>
  );
}
