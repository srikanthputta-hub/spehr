import type { ReactNode } from "react";
import { InlineError } from "@/components/common/InlineError";
import { Button } from "@/components/ui/button";
import { useRolePermissions } from "@/hooks/useRolePermissions";
import { formatDateTime, formatElapsed } from "@/lib/format";
import { listNameOf } from "@/lib/patient-name";
import { Panel } from "./Panel";
import { leavesNetwork, type Transfer, type useTransfers } from "./useTransfers";

const NOT_ALLOWED = "Your role may not do this. System administration can allow it.";

/** The transfers out of this facility that need a decision or did not finish, and those on their way in. */
export function Transfers({ transfers }: { transfers: ReturnType<typeof useTransfers> }) {
  const { can } = useRolePermissions("Admin");
  const { pending, stuck, incoming, error, actingOn, approve, deny, retry, reload } = transfers;
  const mayApprove = can("btn_approve_transfer");
  const mayDeny = can("btn_deny_transfer");

  return (
    <Panel
      title="Transfers"
      note={
        incoming &&
        incoming.length > 0 &&
        `${incoming.length} requested to come here, decided by the other facility`
      }
    >
      {error && (
        <div className="p-3">
          <InlineError message={error} onRetry={() => void reload()} />
        </div>
      )}
      {!pending || !stuck ? (
        !error && <p className="px-3 py-2 text-sm text-ink-2">Loading…</p>
      ) : pending.length + stuck.length === 0 ? (
        <p className="px-3 py-2 text-sm text-ink-2">No transfer waits for approval.</p>
      ) : (
        <ul className="divide-y divide-line">
          {stuck.map((t) => (
            <Item
              key={t.id}
              transfer={t}
              problem={
                <>
                  Transfer not finished: the patient record is still here.{" "}
                  {t.failure_reason ?? "The deletion was started and gave no answer."}
                </>
              }
            >
              <Button
                size="sm"
                disabled={actingOn === t.id || !mayApprove}
                title={mayApprove ? undefined : NOT_ALLOWED}
                onClick={() => void retry(t)}
              >
                Retry deletion
              </Button>
            </Item>
          ))}
          {pending.map((t) => (
            <Item
              key={t.id}
              transfer={t}
              problem={
                <>
                  {t.failure_reason && <>The last attempt failed: {t.failure_reason} </>}
                  {leavesNetwork(t) &&
                    "Outside the network. Approving deletes the patient record here for good."}
                </>
              }
            >
              <Button
                size="sm"
                disabled={actingOn === t.id || !mayApprove}
                title={mayApprove ? undefined : NOT_ALLOWED}
                onClick={() => void approve(t)}
              >
                Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={actingOn === t.id || !mayDeny}
                title={mayDeny ? undefined : NOT_ALLOWED}
                onClick={() => void deny(t)}
              >
                Deny
              </Button>
            </Item>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Item({
  transfer: t,
  problem,
  children,
}: {
  transfer: Transfer;
  problem: ReactNode;
  children: ReactNode;
}) {
  return (
    <li aria-label={`Transfer of ${t.patient_name}`} className="px-3 py-1.5 text-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p>
            <span className="font-semibold text-ink">{listNameOf(t.patient_name)}</span>{" "}
            <span className="tabular-nums text-ink-2">{t.patient_mrn}</span>
          </p>
          <p className="text-ink">To {t.destination_facility}</p>
        </div>
        <div className="flex shrink-0 gap-1">{children}</div>
      </div>
      <p className="text-ink-2">
        {t.reason_for_transfer ?? "Reason not recorded"}. Requested by {t.requesting_physician}
        {t.created_at && (
          <span title={formatDateTime(t.created_at)}>, {formatElapsed(t.created_at)} ago</span>
        )}
        .{t.approved_by && ` Approved by ${t.approved_by}.`}
      </p>
      <p className="font-semibold text-critical empty:hidden">{problem}</p>
    </li>
  );
}
