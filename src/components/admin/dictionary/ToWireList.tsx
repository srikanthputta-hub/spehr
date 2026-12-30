import { useState } from "react";
import { btnNeutral } from "@/components/admin/dictionary/packet-ui";
import { closeAuditFinding, evidenceLine, type AuditFinding } from "@/lib/value-set-audit";
import {
  BoardSection,
  EmptyNote,
  ShowMore,
  rowCls,
  useLimited,
} from "@/components/admin/dictionary/board-ui";

const ACTOR = "vs agent (Claude)";

const GROUPS: Array<{ kind: string; label: string }> = [
  { kind: "code_wiring", label: "Code fixes" },
  { kind: "unbound_matches_data", label: "Sets nothing uses yet" },
  { kind: "inert_binding", label: "Bound, but never matches" },
  { kind: "subset_duplicate", label: "Duplicates" },
  { kind: "other", label: "Other" },
];
/** The group of a finding: one of a kind this list does not know is still listed. */
const groupOf = (f: AuditFinding) => (GROUPS.some((g) => g.kind === f.kind) ? f.kind : "other");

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

  const problem = error ?? failure;

  return (
    <BoardSection
      id="to-wire"
      testId="to-wire"
      count={rows === null ? null : rows.length}
      title="To wire"
      hint="What stands between a published set and being used. Kept current by the Auto Terminologist."
    >
      {problem && (
        <p role="alert" className="px-3 py-2 text-sm text-critical" data-testid="to-wire-error">
          {problem}
        </p>
      )}
      {rows === null && !problem && <EmptyNote>Loading…</EmptyNote>}
      {rows !== null && rows.length === 0 && (
        <EmptyNote testId="to-wire-empty">Every published value set is in use.</EmptyNote>
      )}
      {GROUPS.map((g) => {
        const inGroup = shown.filter((f) => groupOf(f) === g.kind);
        if (inGroup.length === 0) return null;
        return (
          <div key={g.kind}>
            <h3 className="border-b border-line bg-surface-2 px-3 py-0.5 text-xs font-semibold text-ink-2">
              {g.label}
            </h3>
            <ul className="border-b border-line">
              {inGroup.map((f) => (
                <li key={f.id} data-testid="to-wire-row" className={rowCls}>
                  <div className="min-w-[14rem] flex-1">
                    <div className="break-words font-semibold text-ink">{f.headline}</div>
                    {f.suggestedAction && (
                      <div className="text-xs text-ink-2">Next: {f.suggestedAction}</div>
                    )}
                    {(f.detail || evidenceLine(f.evidence)) && (
                      <details className="mt-0.5 text-xs text-ink-2">
                        <summary className="cursor-pointer select-none font-semibold text-teal">
                          Why
                        </summary>
                        <div className="mt-1 space-y-0.5">
                          {f.detail && <p>{f.detail}</p>}
                          {evidenceLine(f.evidence) && <p>Matches: {evidenceLine(f.evidence)}</p>}
                          <p className="text-ink-3">{f.source}</p>
                        </div>
                      </details>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    data-testid="to-wire-dismiss"
                    onClick={() => void dismiss(f.id)}
                    className={btnNeutral}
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
