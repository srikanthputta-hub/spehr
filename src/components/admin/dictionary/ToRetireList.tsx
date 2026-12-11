import { useCallback, useEffect, useState } from "react";
import {
  keepValueSet,
  listRetirementProposals,
  retireValueSet,
  type RetirementProposal,
} from "@/lib/value-set-retirement";
import { btnDanger, btnNeutral } from "@/components/admin/dictionary/packet-ui";

const ACTOR = "vs agent (Claude)";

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
export function ToRetireList() {
  const [rows, setRows] = useState<RetirementProposal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listRetirementProposals());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
      setConfirming(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby="to-retire-heading"
      data-testid="to-retire"
      data-count={rows?.length ?? 0}
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <h2 id="to-retire-heading" className="text-lg font-semibold text-[#0c2340]">
        To retire <span className="text-sm font-normal text-slate-500">({rows?.length ?? 0})</span>
      </h2>
      <p className="mt-1 text-xs text-slate-600">
        Published value sets nobody uses. Delete the set in VSAC if it is one of ours, then press
        Retire in SPEHR. Nothing changes until you do.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700" data-testid="to-retire-error">
          {error}
        </p>
      )}
      {rows === null && !error && <p className="mt-2 text-sm text-slate-500">Loading…</p>}
      {rows !== null && rows.length === 0 && (
        <p className="mt-2 text-sm text-slate-600" data-testid="to-retire-empty">
          Nothing to retire right now.
        </p>
      )}
      {rows !== null && rows.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-100">
          {rows.map((r) => (
            <li
              key={r.requestId}
              data-testid={`to-retire-row-${r.setId}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 text-sm"
            >
              <div className="min-w-[12rem] flex-1">
                <div className="break-words font-semibold text-slate-900">{r.name}</div>
                <div className="text-xs text-slate-600">
                  {r.oid ? `OID ${r.oid} · ` : ""}
                  {daysAgo(r.proposedAt)}
                </div>
                <div className="text-xs text-slate-600">{r.reason}</div>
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
    </section>
  );
}
