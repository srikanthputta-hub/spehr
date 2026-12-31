import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ClipboardCheck } from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/EmptyState";
import { ModalDialog } from "@/components/common/ModalDialog";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { allergyStatus, type ChartedAllergy } from "@/lib/allergies";
import { formatTime } from "@/lib/format";
import {
  giveDose,
  patientName,
  type Actor,
  type UnitData,
  type UnitPatient,
} from "@/lib/worklist-data";
import { DOSE_HORIZON_HOURS, toggleDose, type DoseRow } from "@/lib/worklists";
import { cn } from "@/lib/utils";
import {
  DueBadge,
  Panel,
  PatientMeta,
  PATIENT_NAME,
  PHONE_ONLY,
  TABLE,
  TD,
  TH,
  THEAD,
  WIDE_ONLY,
} from "./parts";

type Patients = Map<string, UnitPatient>;

/** A checkbox, and the 40 px square around it that also ticks it. */
const BOX = "h-4 w-4 accent-[var(--teal)]";
const TICK = "-m-3 inline-grid h-10 w-10 place-items-center";

function PatientCell({ mrn, patients }: { mrn: string; patients: Patients }) {
  const p = patients.get(mrn);
  return (
    <td className={TD}>
      <Link to="/patient/$mrn" params={{ mrn }} className={PATIENT_NAME}>
        {p ? patientName(p) : mrn}
      </Link>
      <PatientMeta parts={[mrn, `Room ${p?.room ?? "—"}`]} />
    </td>
  );
}

const doseState = (d: DoseRow) =>
  d.blocked ?? (d.kind === "first" ? "First dose, verified" : "Repeat dose");

/** Why an order cannot be given now. */
function BlockedBadge({ dose }: { dose: DoseRow }) {
  const quiet = dose.group === "unverified" || dose.blocked?.startsWith("Home");
  return (
    <StatusBadge
      className="max-sm:whitespace-normal max-sm:leading-tight"
      status={quiet ? "neutral" : "warning"}
      label={dose.blocked ?? "Not for administration"}
    />
  );
}

function GiveDialog({
  doses,
  patient,
  mrn,
  charted,
  nurse,
  onClose,
  onDone,
}: {
  /** Doses of one patient. */
  doses: DoseRow[];
  patient: UnitPatient | undefined;
  mrn: string;
  charted: ChartedAllergy[];
  nurse: Actor;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Array<{ key: string; text: string }>>([]);
  const [given, setGiven] = useState<Set<string>>(new Set());
  const left = doses.filter((d) => !given.has(d.key));
  const allergies = patient ? allergyStatus(patient, charted) : null;

  const give = async () => {
    setBusy(true);
    setFailed([]);
    const done = new Set(given);
    const problems: typeof failed = [];
    // One at a time: each dose is its own record, and one refusal must not hide behind another.
    for (const d of left) {
      try {
        await giveDose(d, nurse);
        done.add(d.key);
      } catch (e) {
        problems.push({
          key: d.key,
          text: `${d.medication}: ${e instanceof Error ? e.message : "not saved"}`,
        });
      }
    }
    setGiven(done);
    setBusy(false);
    onDone();
    const n = done.size - given.size;
    if (n) toast.success(`${n} dose${n === 1 ? "" : "s"} recorded as given`);
    if (problems.length) setFailed(problems);
    else onClose();
  };

  return (
    <ModalDialog
      title={`Record ${left.length} dose${left.length === 1 ? "" : "s"} as given`}
      description="A recorded dose cannot be undone here. Check the patient's wristband first."
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {failed.length ? "Close" : "Cancel"}
          </Button>
          <Button onClick={give} disabled={busy || left.length === 0}>
            {busy ? "Recording…" : failed.length ? "Try again" : "Mark given"}
          </Button>
        </>
      }
    >
      <p className="mb-2 text-sm" data-testid="dose-patient">
        <strong>{patient ? patientName(patient) : "Name not read"}</strong> · {mrn} · Room{" "}
        {patient?.room ?? "—"}
        <span className={cn("block", allergies?.state !== "none" && "font-semibold text-critical")}>
          Allergies: {allergies?.text ?? "not read"}
        </span>
      </p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {left.map((d) => (
          <li key={d.key} className="px-3 py-2 text-sm">
            {d.medication} <span className="text-muted-foreground">{d.detail}</span>
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <div
          role="alert"
          className="mt-3 rounded-md border border-critical/40 bg-critical-soft p-3"
        >
          <div className="text-sm font-semibold text-critical">Not recorded</div>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {failed.map((f) => (
              <li key={f.key}>{f.text}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">Recorded as {nurse.name}.</p>
    </ModalDialog>
  );
}

export function MedicationWorklist({
  doses,
  patients,
  charted,
  actor,
  canGive,
  now,
  onChanged,
}: {
  doses: DoseRow[];
  patients: Patients;
  /** The allergies table for these patients. */
  charted: UnitData["charted"];
  actor: Actor;
  /** Why this person may not record doses, or null. */
  canGive: string | null;
  now: number;
  onChanged: () => void;
}) {
  const [ticked, setTicked] = useState<DoseRow[]>([]);
  const [confirming, setConfirming] = useState<DoseRow[] | null>(null);
  const due = doses.filter((d) => d.group === "due");
  const later = doses.filter((d) => d.group === "later").length;
  const never = doses.filter((d) => d.group === "not-for-administration");
  const givable = due.filter((d) => !d.blocked);
  // A dose that was ticked and has since been held or given drops out by itself.
  const isTicked = (d: DoseRow) => ticked.some((t) => t.key === d.key);
  const chosen = givable.filter(isTicked);
  const patientMrn = chosen[0]?.mrn;
  const ofPatient = givable.filter((d) => d.mrn === patientMrn);
  const overdue = due.filter((d) => d.dueAt !== null && now > d.dueAt).length;

  return (
    <div className="space-y-4">
      <Panel
        title={`Medication due (${due.length})`}
        note={
          <>
            {overdue > 0 && (
              <span className="font-semibold text-critical">{overdue} OVERDUE · </span>
            )}
            Next {DOSE_HORIZON_HOURS} hours{later > 0 && ` · ${later} due later`}
          </>
        }
        right={
          <Button
            size="sm"
            disabled={!!canGive || chosen.length === 0}
            title={canGive ?? undefined}
            onClick={() => setConfirming(chosen)}
          >
            Mark given{chosen.length > 0 && ` (${chosen.length})`}
          </Button>
        }
      >
        {canGive && (
          <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
            {canGive}
          </p>
        )}
        {due.length === 0 ? (
          <EmptyState
            icon={ClipboardCheck}
            className="border-0 py-8"
            description={`No dose is due in the next ${DOSE_HORIZON_HOURS} hours.`}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead className={THEAD}>
                <tr>
                  <th className={`${TH} w-10`}>
                    {/* Doses are recorded for one patient at a time, so this needs one ticked first. */}
                    <label className={TICK}>
                      <input
                        type="checkbox"
                        className={BOX}
                        aria-label={
                          patientMrn
                            ? `Select every dose of ${patientMrn} that can be given`
                            : "Select a dose first to select every dose of that patient"
                        }
                        disabled={!!canGive || !patientMrn}
                        checked={!!patientMrn && chosen.length === ofPatient.length}
                        onChange={(e) => setTicked(e.target.checked ? ofPatient : [])}
                      />
                    </label>
                  </th>
                  <th className={TH}>Due</th>
                  <th className={TH}>Patient</th>
                  <th className={TH}>Medication</th>
                  <th className={cn(TH, WIDE_ONLY)}>State</th>
                </tr>
              </thead>
              <tbody>
                {due.map((d) => (
                  <tr
                    key={d.key}
                    className={cn(
                      "border-b border-border last:border-0",
                      d.dueAt !== null && now > d.dueAt && "bg-critical-soft",
                    )}
                  >
                    <td className={TD}>
                      <label className={TICK}>
                        <input
                          type="checkbox"
                          className={BOX}
                          aria-label={`Select ${d.medication} for ${d.mrn}`}
                          disabled={!!canGive || !!d.blocked}
                          checked={!d.blocked && isTicked(d)}
                          onChange={() => setTicked(toggleDose(chosen, d))}
                        />
                      </label>
                    </td>
                    <td className={TD}>
                      {d.dueAt === null && !d.blocked ? (
                        <span className="text-xs text-muted-foreground">When needed</span>
                      ) : (
                        <DueBadge dueAt={d.dueAt} now={now} />
                      )}
                      {d.dueAt !== null && (
                        <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                          {formatTime(d.dueAt)}
                        </div>
                      )}
                    </td>
                    <PatientCell mrn={d.mrn} patients={patients} />
                    <td className={cn(TD, "max-sm:[overflow-wrap:anywhere]")}>
                      {d.medication}
                      <div className="text-xs text-muted-foreground">{d.detail}</div>
                      <div className={cn(PHONE_ONLY, "mt-1 text-xs")}>{doseState(d)}</div>
                    </td>
                    <td className={cn(TD, WIDE_ONLY, "text-xs")}>{doseState(d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {never.length > 0 && (
        <Panel
          title={`Not for administration (${never.length})`}
          note="Held, rejected and home medications cannot be marked given"
        >
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead className={THEAD}>
                <tr>
                  <th className={TH}>Patient</th>
                  <th className={TH}>Medication</th>
                  <th className={cn(TH, WIDE_ONLY)}>Reason</th>
                </tr>
              </thead>
              <tbody>
                {never.map((d) => (
                  <tr key={d.key} className="border-b border-border last:border-0">
                    <PatientCell mrn={d.mrn} patients={patients} />
                    <td className={cn(TD, "max-sm:[overflow-wrap:anywhere]")}>
                      {d.medication}
                      <div className="text-xs text-muted-foreground">{d.detail}</div>
                      <div className={cn(PHONE_ONLY, "mt-1")}>
                        <BlockedBadge dose={d} />
                      </div>
                    </td>
                    <td className={cn(TD, WIDE_ONLY)}>
                      <BlockedBadge dose={d} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {confirming && (
        <GiveDialog
          doses={confirming}
          mrn={confirming[0].mrn}
          patient={patients.get(confirming[0].mrn)}
          charted={charted.filter((c) => c.mrn === confirming[0].mrn)}
          nurse={actor}
          onClose={() => {
            setConfirming(null);
            setTicked([]);
          }}
          onDone={onChanged}
        />
      )}
    </div>
  );
}

/** Orders waiting for a pharmacist, longest wait first. Verification itself stays on the pharmacy queue. */
export function PharmacyWorklist({
  doses,
  patients,
  now,
}: {
  doses: DoseRow[];
  patients: Patients;
  now: number;
}) {
  const held = doses.filter((d) => d.blocked?.startsWith("Held"));
  const waiting = doses.filter((d) => d.group === "unverified");
  const rows = [...held, ...waiting];
  return (
    <Panel
      title={`Waiting for pharmacy (${rows.length})`}
      note="Due time is when the first dose should reach the patient"
      right={
        <Button asChild size="sm" variant="outline">
          <Link to="/pharmacy-queue">Open pharmacy queue</Link>
        </Button>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          className="border-0 py-8"
          description="No order is waiting for verification or on safety hold."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <thead className={THEAD}>
              <tr>
                <th className={TH}>First dose</th>
                <th className={TH}>Patient</th>
                <th className={TH}>Medication</th>
                <th className={cn(TH, WIDE_ONLY)}>State</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr
                  key={d.key}
                  className={cn(
                    "border-b border-border last:border-0",
                    d.dueAt !== null && now > d.dueAt && "bg-critical-soft",
                  )}
                >
                  <td className={TD}>
                    <DueBadge dueAt={d.dueAt} now={now} />
                  </td>
                  <PatientCell mrn={d.mrn} patients={patients} />
                  <td className={cn(TD, "max-sm:[overflow-wrap:anywhere]")}>
                    {d.medication}
                    <div className="text-xs text-muted-foreground">{d.detail}</div>
                    <div className={cn(PHONE_ONLY, "mt-1")}>
                      <BlockedBadge dose={d} />
                    </div>
                  </td>
                  <td className={cn(TD, WIDE_ONLY)}>
                    <BlockedBadge dose={d} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
