import { useCallback, useEffect, useState } from "react";
import {
  closeAuditFinding,
  evidenceLine,
  listAuditFindings,
  type AuditFinding,
} from "@/lib/value-set-audit";
import { btnNeutral } from "@/components/admin/dictionary/packet-ui";

const ACTOR = "vs agent (Claude)";

const KIND_LABEL: Record<string, string> = {
  unbound_matches_data: "Unused",
  inert_binding: "Bound, no match",
  subset_duplicate: "Duplicate",
  code_wiring: "Code fix",
};

/**
 * What stands between a published value set and being used. Kept current by the Auto Terminologist's usage
 * audit; the engineering findings are added by hand. Read-only apart from Dismiss.
 */
export function ToWireList() {
  const [rows, setRows] = useState<AuditFinding[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listAuditFindings());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const dismiss = async (id: string) => {
    setBusy(id);
    try {
      await closeAuditFinding(id, "dismissed", ACTOR, "Not needed");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby="to-wire-heading"
      data-testid="to-wire"
      data-count={rows?.length ?? 0}
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <h2 id="to-wire-heading" className="text-lg font-semibold text-[#0c2340]">
        To wire <span className="text-sm font-normal text-slate-500">({rows?.length ?? 0})</span>
      </h2>
      <p className="mt-1 text-xs text-slate-600">
        What stands between a published value set and being used across the system. The Auto
        Terminologist keeps this list current.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700" data-testid="to-wire-error">
          {error}
        </p>
      )}
      {rows === null && !error && <p className="mt-2 text-sm text-slate-500">Loading…</p>}
      {rows !== null && rows.length === 0 && (
        <p className="mt-2 text-sm text-slate-600" data-testid="to-wire-empty">
          Every published value set is in use.
        </p>
      )}
      {rows !== null && rows.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-100">
          {rows.map((f) => (
            <li
              key={f.id}
              data-testid="to-wire-row"
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-2.5 text-sm"
            >
              <div className="min-w-[12rem] flex-1">
                <div className="break-words font-semibold text-slate-900">
                  <span className="mr-2 rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                    {KIND_LABEL[f.kind] ?? f.kind}
                  </span>
                  {f.headline}
                </div>
                {f.detail && <div className="text-xs text-slate-600">{f.detail}</div>}
                {evidenceLine(f.evidence) && (
                  <div className="text-xs text-slate-600">Matches: {evidenceLine(f.evidence)}</div>
                )}
                {f.suggestedAction && (
                  <div className="text-xs text-slate-800">Next: {f.suggestedAction}</div>
                )}
                <div className="text-[11px] text-slate-500">{f.source}</div>
              </div>
              <button
                type="button"
                className={btnNeutral}
                disabled={busy !== null}
                data-testid="to-wire-dismiss"
                onClick={() => void dismiss(f.id)}
              >
                {busy === f.id ? "Dismissing…" : "Dismiss"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
