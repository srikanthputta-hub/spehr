import { InlineError } from "@/components/common/InlineError";
import { readFailed } from "@/lib/read-error";
import { useState } from "react";
import { keepValueSet, retireValueSet, type RetirementProposal } from "@/lib/value-set-retirement";
import { btnDanger, btnNeutral } from "@/components/admin/dictionary/packet-ui";
import { BoardSection, EmptyNote } from "@/components/admin/dictionary/board-ui";

const ACTOR = "vs agent (Claude)";

/** The shared closing sentence is the same on every row, so the board leaves it out. */
function shortReason(reason: string): string {
  return reason
    .replace(/\s*Proposed for retirement so the library only holds sets that are used\.?/i, "")
    .trim();
}

function daysAgo(iso: string | null): string {
  if (!iso) return "date not recorded";
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return d <= 0 ? "proposed today" : `proposed ${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * Published value sets nobody uses, proposed for retirement by the Auto Terminologist.
 * The set is untouched until Retire is pressed. The confirmation is inline (never a native dialog)
 * so the vs agent can answer it.
 */
export function ToRetireList({
  rows,
  error,
  onChanged,
}: {
  rows: RetirementProposal[] | null;
  error: string | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
      setConfirming(null);
      setFailure(null);
      onChanged();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <BoardSection
      id="to-retire"
      testId="to-retire"
      count={rows === null ? null : rows.length}
      title="To retire"
      hint="Published sets nobody uses. Delete in VSAC if it is one of ours, then Retire in SPEHR."
      tone="rose"
    >
      {error && (
        <div className="py-2" data-testid="to-retire-error">
          <InlineError
            message={
              readFailed("The sets to retire", error) +
              (rows?.length ? " What is shown may be out of date." : "")
            }
            onRetry={onChanged}
          />
        </div>
      )}
      {failure && (
        <p role="alert" className="py-2 text-sm text-red-700">
          {failure}
        </p>
      )}
      {rows === null && !error && <EmptyNote>Loading…</EmptyNote>}
      {rows !== null && rows.length === 0 && (
        <EmptyNote testId="to-retire-empty">Nothing to retire right now.</EmptyNote>
      )}
      {rows !== null && rows.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => (
            <li
              key={r.requestId}
              data-testid={`to-retire-row-${r.setId}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
            >
              <div className="min-w-0 basis-full space-y-0.5 sm:flex-1 sm:basis-0">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="break-words text-sm font-semibold text-slate-900">{r.name}</span>
                  <span className="text-xs text-slate-500">{daysAgo(r.proposedAt)}</span>
                </div>
                {r.oid && (
                  <div className="break-all font-mono text-[11px] text-slate-500">{r.oid}</div>
                )}
                <div className="line-clamp-2 text-xs text-slate-600" title={r.reason}>
                  {shortReason(r.reason)}
                </div>
                {r.boundTo.length > 0 && (
                  <div className="text-xs text-amber-800" data-testid="to-retire-bound">
                    Still bound to {r.boundTo.join(", ")}. Retiring it detaches them.
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {confirming === r.requestId ? (
                  <>
                    <span className="text-xs text-slate-700">
                      Deleted in VSAC (or not ours)? This marks it deprecated.
                    </span>
                    <button
                      type="button"
                      className={btnDanger}
                      disabled={busy !== null}
                      data-testid="to-retire-confirm"
                      onClick={() =>
                        void run(r.requestId, () => retireValueSet(r.requestId, ACTOR))
                      }
                    >
                      {busy === r.requestId ? "Retiring…" : "Yes, retire it"}
                    </button>
                    <button
                      type="button"
                      className={btnNeutral}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={btnDanger}
                      disabled={busy !== null}
                      data-testid="to-retire-retire"
                      onClick={() => setConfirming(r.requestId)}
                    >
                      Retire in SPEHR
                    </button>
                    <button
                      type="button"
                      className={btnNeutral}
                      disabled={busy !== null}
                      data-testid="to-retire-keep"
                      onClick={() =>
                        void run(`keep-${r.requestId}`, () => keepValueSet(r.requestId, ACTOR))
                      }
                    >
                      {busy === `keep-${r.requestId}` ? "Keeping…" : "Keep it"}
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </BoardSection>
  );
}
