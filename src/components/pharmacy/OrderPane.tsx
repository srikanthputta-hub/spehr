import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { buildAnalytes, isCriticalFlag, RESULT_FLAG_TEXT } from "@/components/chart/logic/results";
import type { LabRow } from "@/components/chart/types";
import { InlineError } from "@/components/common/InlineError";
import { DetailSection } from "@/components/common/WorkQueue";
import { SlaCountdown } from "@/components/patient/SlaCountdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { allergyStatus, type AllergyStatus } from "@/lib/allergies";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import { isReason } from "@/lib/order-basket";
import { MED_STATUSES, canVerify, medStatusLabel } from "@/lib/order-status";
import { bannerAgeSex } from "@/lib/patient-banner";
import { listName } from "@/lib/patient-name";
import { heldReason, orderDrug, orderMrn, type ReviewOrder } from "@/lib/pharmacy-review";
import { autoDecisionFor } from "@/lib/safety-alert-resolution";
import { cn } from "@/lib/utils";

export interface HeldAlert {
  id: string;
  kind: string;
  medication_order_id: string | null;
  auto_resolve_at: string | null;
  risk_score: number | null;
  created_at: string;
  drug: string | null;
  drug_b: string | null;
  allergy_name: string | null;
  family: string | null;
  severity: string | null;
}

export interface QueueOrder extends ReviewOrder {
  dose: string | null;
  route: string | null;
  frequency: string | null;
  created_at?: string | null;
  ordering_physician?: string | null;
  indication?: string | null;
  duration?: string | null;
}

interface PanePatient {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  gender: string | null;
  room: string | null;
  diagnosis: string | null;
  chief_complaint: string | null;
}

interface ActiveMed {
  id: string;
  drug_name: string | null;
  medication_name: string | null;
  dose: string | null;
  route: string | null;
  frequency: string | null;
}

interface Context {
  patient: PanePatient | null;
  allergies: AllergyStatus;
  /** Null: could not be read. */
  meds: ActiveMed[] | null;
  labs: LabRow[] | null;
}

export const doseText = (o: {
  dose: string | null;
  route: string | null;
  frequency: string | null;
}): string => [o.dose, o.route, o.frequency].filter(Boolean).join(" ") || "Dose not recorded";

/** What a pharmacist looks at before a drug is verified: kidney function, potassium and clotting. */
const DRUG_LABS = ["2160-0", "2823-3", "6301-6", "777-3"];
const ACTIVE = [...MED_STATUSES.approved, ...MED_STATUSES.dispensed, ...MED_STATUSES.given];

/**
 * The patient behind an order, read again for every order. A pharmacist cannot verify against allergies the screen has
 * not read, so those fail the whole read; medicines and results that could not be read are named as such.
 */
async function loadContext(mrn: string): Promise<Context> {
  const [p, a, m, l] = await Promise.all([
    supabase
      .from("patients")
      .select(
        "mrn, first_name, last_name, age, gender, room, diagnosis, chief_complaint, allergies, environmental_allergies",
      )
      .eq("mrn", mrn)
      .maybeSingle(),
    supabase.from("allergies").select("substance, reaction, status").eq("mrn", mrn),
    supabase
      .from("medication_orders")
      .select("id, drug_name, medication_name, dose, route, frequency")
      .eq("mrn", mrn)
      .in("status", ACTIVE)
      .is("stopped_at", null)
      .order("created_at", { ascending: false })
      .limit(40),
    supabase
      .from("lab_orders")
      .select("id, test_type, loinc_code, status, result_value, ordered_by, created_at")
      .eq("patient_mrn", mrn)
      .in("loinc_code", DRUG_LABS)
      .not("result_value", "is", null)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  if (p.error ?? a.error) throw new Error((p.error ?? a.error)!.message);
  return {
    patient: p.data,
    allergies: allergyStatus(
      p.data ?? {},
      // A row that was withdrawn is not an allergy; a row without a status still is.
      (a.data ?? []).filter((r) => !/inactive|resolved|refuted|error/i.test(r.status ?? "")),
    ),
    meds: m.error ? null : m.data,
    labs: l.error ? null : l.data,
  };
}

/** One order beside the queue: the patient, the allergies, the order, and what else bears on giving it. */
export function OrderPane({
  order,
  alert,
  now,
  acting,
  can,
  onVerify,
  onReject,
}: {
  order: QueueOrder;
  alert: HeldAlert | undefined;
  now: number;
  acting: boolean;
  can: { verify: boolean; reject: boolean };
  onVerify: () => void;
  onReject: (patientName: string | null) => void;
}) {
  const mrn = orderMrn(order);
  const [context, setContext] = useState<Context | null>(null);
  const [failed, setFailed] = useState(!mrn);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setContext(null);
    setFailed(!mrn);
    if (mrn)
      loadContext(mrn).then(
        (c) => current && setContext(c),
        () => current && setFailed(true),
      );
    return () => {
      current = false;
    };
  }, [mrn, attempt]);

  const p = context?.patient;
  const waits = canVerify(order.status);
  const noRight = "Your role cannot do this";
  return (
    <>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{orderDrug(order)}</h2>
        <p className="text-sm text-ink">{doseText(order)}</p>
        <p className="mt-0.5 text-xs text-ink-2">
          Ordered {formatDateTime(order.created_at)}, waiting {formatElapsed(order.created_at, now)}
          {order.ordering_physician && ` · ${order.ordering_physician}`}
        </p>
        {waits ? (
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              onClick={onVerify}
              disabled={acting || !context || !can.verify}
              title={can.verify ? "Releases the order to the administration record" : noRight}
            >
              Verify
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onReject(p ? listName(p) : null)}
              disabled={acting || !can.reject}
              title={can.reject ? "Asks for a reason" : noRight}
            >
              Reject…
            </Button>
          </div>
        ) : (
          <div data-testid="rx-held" className="mt-2 border-l-[3px] border-critical pl-2 text-sm">
            <p className="font-bold text-critical">{medStatusLabel(order.status)}</p>
            <p className="text-ink">
              {alert
                ? `${heldReason(alert)}${alert.severity ? ` (${alert.severity.toLowerCase()} severity)` : ""}`
                : "The reason is not recorded with this order."}
            </p>
            <p className="mt-1 text-xs text-ink-2">
              It cannot be verified until the alert is decided, by a physician or under Safety
              Alerts.
            </p>
            {alert && (
              <p className="text-xs text-ink-2">
                Risk score {alert.risk_score ?? "not recorded"} of 100.{" "}
                <SlaCountdown
                  autoResolveAt={alert.auto_resolve_at}
                  createdAt={alert.created_at}
                  nowTs={now}
                />
                {`; at this score the simulation ${autoDecisionFor(alert) === "Rejected" ? "rejects" : "releases"} the order.`}
              </p>
            )}
          </div>
        )}
      </div>
      {failed ? (
        <div className="p-3">
          <InlineError
            message={
              mrn
                ? "The allergies could not be read, so this order cannot be verified."
                : "This order names no patient, so it cannot be verified."
            }
            onRetry={mrn ? () => setAttempt((n) => n + 1) : undefined}
          />
        </div>
      ) : (
        <>
          <DetailSection title="Patient">
            {!context ? (
              "Loading…"
            ) : (
              <>
                <Link
                  to="/patient/$mrn"
                  params={{ mrn: mrn! }}
                  className="font-semibold text-teal hover:underline"
                >
                  {listName(p)}
                </Link>
                <span className="text-ink-2">
                  {" "}
                  {p && `${bannerAgeSex(p.age, p.gender)} · `}
                  {mrn}
                  {p?.room && ` · Bed ${p.room}`}
                </span>
                <span className="block">
                  {p?.diagnosis || p?.chief_complaint || "Diagnosis not recorded"}
                </span>
              </>
            )}
          </DetailSection>
          <DetailSection title="Allergies" data-testid="rx-allergies">
            <Allergies status={context?.allergies ?? null} />
          </DetailSection>
          {(order.indication || order.duration) && (
            <DetailSection title="Order details">
              {order.indication && <p>Indication: {order.indication}</p>}
              {order.duration && <p>Duration: {order.duration}</p>}
            </DetailSection>
          )}
          <DetailSection title="Kidney function, potassium and clotting">
            <DrugLabs labs={context?.labs} sex={p?.gender ?? null} now={now} />
          </DetailSection>
          <DetailSection title="Other active medications">
            {!context ? (
              "Loading…"
            ) : !context.meds ? (
              <span className="text-warning">Could not be read</span>
            ) : context.meds.length === 0 ? (
              <span className="text-ink-2">None</span>
            ) : (
              <ul>
                {context.meds.map((m) => (
                  <li key={m.id}>
                    {orderDrug(m)} <span className="text-ink-2">{doseText(m)}</span>
                  </li>
                ))}
              </ul>
            )}
          </DetailSection>
        </>
      )}
    </>
  );
}

/** As the chart has them: recorded, none, or not recorded, which is not "none". */
function Allergies({ status }: { status: AllergyStatus | null }) {
  if (!status) return <>Loading…</>;
  if (status.state === "recorded")
    return <span className="font-semibold text-critical">{status.text}</span>;
  return status.state === "none" ? (
    <>No known allergies</>
  ) : (
    <span className="text-warning">
      Not recorded. Ask before verifying: this does not mean there are none.
    </span>
  );
}

function DrugLabs({
  labs,
  sex,
  now,
}: {
  labs: LabRow[] | null | undefined;
  sex: string | null;
  now: number;
}) {
  if (labs === undefined) return <>Loading…</>;
  if (labs === null) return <span className="text-warning">Could not be read</span>;
  if (labs.length === 0) return <span className="text-ink-2">No results</span>;
  return (
    <table className="w-full tabular-nums">
      <tbody>
        {buildAnalytes(labs, sex).map(({ key, name, latest }) => (
          <tr key={key}>
            <th scope="row" className="py-px pr-2 text-left font-normal">
              {name}
            </th>
            <td
              className={cn(
                "py-px pr-2 text-right",
                latest.flag && "font-bold",
                latest.flag && (isCriticalFlag(latest.flag) ? "text-critical" : "text-warning"),
              )}
            >
              {latest.text} {latest.unit} {latest.flag && RESULT_FLAG_TEXT[latest.flag]}
            </td>
            <td className="py-px text-right text-ink-2">{formatCellTime(latest.at, now)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RejectDialog({
  order,
  acting,
  onClose,
  onReject,
}: {
  order: QueueOrder;
  acting: boolean;
  onClose: () => void;
  onReject: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject {orderDrug(order)}</DialogTitle>
          <DialogDescription>
            The order will not reach the administration record and the prescriber has to order
            again.
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor="reject-reason">Reason (required)</Label>
        <Textarea
          id="reject-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1"
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={acting}>
            Keep the order
          </Button>
          <Button
            variant="destructive"
            onClick={() => onReject(reason)}
            disabled={acting || !isReason(reason)}
          >
            Reject order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
