import { InlineError } from "@/components/common/InlineError";
import { readFailed } from "@/lib/read-error";
import { useState } from "react";
import { closeAuditFinding, evidenceLine, type AuditFinding } from "@/lib/value-set-audit";
import {
  BoardSection,
  EmptyNote,
  ShowMore,
  useLimited,
} from "@/components/admin/dictionary/board-ui";

const ACTOR = "vs agent (Claude)";

const GROUPS: Array<{ kind: string; label: string }> = [
  { kind: "code_wiring", label: "Code fixes" },
  { kind: "unbound_matches_data", label: "Sets nothing uses yet" },
  { kind: "inert_binding", label: "Bound, but never matches" },
  { kind: "subset_duplicate", label: "Duplicates" },
];

/**
 * What stands between a published value set and being used. Kept current by the Auto Terminologist's usage audit;
 * the engineering findings are added by hand. The first few show; the explanation sits behind "Why".
 */
export function ToWireList({
  rows,
  error,
  onChanged,
}: {
  rows: AuditFinding[] | null;
  error: string | null;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const list = rows ?? [];
  const { shown, hidden, all, toggle } = useLimited(list, 6);

  const dismiss = async (id: string) => {
    setBusy(id);
    try {
      await closeAuditFinding(id, "dismissed", ACTOR, "Not needed");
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
      id="to-wire"
      testId="to-wire"
      count={rows === null ? null : rows.length}
      title="To wire"
      hint="What stands between a published set and being used. Kept current by the Auto Terminologist."
      tone="sky"
    >
      {error && (
        <div className="py-2" data-testid="to-wire-error">
          <InlineError
            message={
              readFailed("The sets to wire", error) +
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
        <EmptyNote testId="to-wire-empty">Every published value set is in use.</EmptyNote>
      )}
      {GROUPS.map((g) => {
        const inGroup = shown.filter((f) => f.kind === g.kind);
        if (inGroup.length === 0) return null;
        return (
          <div key={g.kind} className="pt-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              {g.label}
            </h3>
            <ul className="mt-1 divide-y divide-slate-100">
              {inGroup.map((f) => (
                <li
                  key={f.id}
                  data-testid="to-wire-row"
                  className="flex items-start justify-between gap-x-4 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="break-words text-sm font-semibold text-slate-900">
                      {f.headline}
                    </div>
                    {f.suggestedAction && (
                      <div className="text-xs text-slate-600">Next: {f.suggestedAction}</div>
                    )}
                    {(f.detail || evidenceLine(f.evidence)) && (
                      <details className="mt-0.5 text-xs text-slate-600">
                        <summary className="cursor-pointer select-none font-semibold text-sky-700">
                          Why
                        </summary>
                        <div className="mt-1 space-y-0.5">
                          {f.detail && <p>{f.detail}</p>}
                          {evidenceLine(f.evidence) && <p>Matches: {evidenceLine(f.evidence)}</p>}
                          <p className="text-slate-500">{f.source}</p>
                        </div>
                      </details>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    data-testid="to-wire-dismiss"
                    onClick={() => void dismiss(f.id)}
                    className="h-8 shrink-0 rounded-md px-3 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy === f.id ? "Dismissing…" : "Dismiss"}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <ShowMore hidden={hidden} all={all} toggle={toggle} noun="items" />
    </BoardSection>
  );
}
