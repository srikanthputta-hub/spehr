import { Bot } from "lucide-react";
import { CHROME_RULES, CHROME_STEPS, chromePrompt } from "@/lib/vsac-chrome-guide";
import { CopyButton } from "@/components/admin/dictionary/packet-ui";

/**
 * "Using this with Claude in Chrome": the short flow and the paste-ready prompt.
 * Human-facing: it lives in Reviewer details and the needs-attention view, never in the
 * always-visible part of an agent-facing page.
 */
export function PacketChromeGuide() {
  const url =
    typeof window !== "undefined"
      ? `${window.location.origin}/system-admin?tab=dictionary&subtab=autoterm`
      : "/system-admin?tab=dictionary&subtab=autoterm";
  return (
    <details
      data-testid="chrome-guide"
      data-field="chrome_guide"
      className="rounded-xl border border-sky-200 bg-sky-50/60 px-4 py-3"
    >
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-sky-900">
        <Bot className="h-4 w-4" aria-hidden />
        Using this with Claude in Chrome
      </summary>
      <div className="mt-3 space-y-4 text-sm text-slate-800">
        <div>
          <h4 className="font-semibold">Steps</h4>
          <ol className="mt-1 list-decimal space-y-1 pl-5" data-testid="chrome-steps">
            {CHROME_STEPS.map((s) => (
              <li key={s} className="break-words">
                {s}
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h4 className="font-semibold text-red-800">Rules</h4>
          <ul className="mt-1 list-disc space-y-1 pl-5" data-testid="chrome-rules">
            {CHROME_RULES.map((r) => (
              <li key={r} className="break-words">
                {r}
              </li>
            ))}
          </ul>
        </div>
        <CopyButton
          text={() => chromePrompt(url)}
          what="the Claude in Chrome prompt"
          label="Copy Claude in Chrome prompt"
          testId="copy-chrome-prompt"
        />
      </div>
    </details>
  );
}
