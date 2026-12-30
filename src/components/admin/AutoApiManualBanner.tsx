import { useAutoApiEnabled } from "@/hooks/useAutomationEnabled";

/** Says what does not run while automatic coding is switched off. */
export function AutoApiManualBanner() {
  if (useAutoApiEnabled()) return null;
  return (
    <p className="border-b border-warning-line bg-warning-soft px-3 py-1.5 text-xs text-ink">
      <strong className="text-warning">Automatic coding is off.</strong> New text is not coded by
      itself, and code suggestions in order entry, RxNorm drug checks and the plain-English
      explanations in the patient portal are paused.
    </p>
  );
}
