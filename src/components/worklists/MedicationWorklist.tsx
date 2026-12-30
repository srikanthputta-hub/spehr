import { Fragment, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { allergyStatus, type ChartedAllergy } from "@/lib/allergies";
import { formatCellTime } from "@/lib/format";
import { listName } from "@/lib/patient-name";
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
  Due,
  ListBar,
  ListTitle,
  Nothing,
  PatientCells,
  PatientLink,
  TD,
  TH,
  WorkTable,
  type Patients,
} from "./parts";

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
      <ul className="divide-y divide-line border-y border-line">
        {left.map((d) => (
          <li key={d.key} className="px-2 py-1 text-sm">
            <span className="font-semibold">{d.medication}</span> {d.detail}
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <div
          role="alert"
          className="mt-3 border-l-[3px] border-l-critical bg-critical-soft px-3 py-1.5"
        >
          <div className="text-sm font-semibold text-critical">Not recorded</div>
          <ul className="mt-1 list-disc pl-5 text-sm">
            {failed.map((f) => (
              <li key={f.key}>{f.text}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-3">Recorded as {nurse.name}.</p>
    </ModalDialog>
  );
}

/**
 * Doses due by patient. A box belongs to one patient: ticking a dose or a box of somebody else starts a new selection,
 * so one confirmation never covers two people.
 */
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
  // A dose that was ticked and has since been held or given drops out by itself.
  const isTicked = (d: DoseRow) => !d.blocked && ticked.some((t) => t.key === d.key);
  const chosen = due.filter(isTicked);
  // Patients in the order of their most urgent dose.
  const groups = [...new Set(due.map((d) => d.mrn))].map((mrn) => ({
    mrn,
    doses: due.filter((d) => d.mrn === mrn),
  }));

  return (
    <>
      <ListBar
        right={
          <>
            {chosen.length > 0 && (
              <span className="text-ink">
                {listName(patients.get(chosen[0].mrn), chosen[0].mrn)}
              </span>
            )}
            <Button
              size="sm"
              disabled={!!canGive || chosen.length === 0}
              title={canGive ?? undefined}
              onClick={() => setConfirming(chosen)}
            >
              Mark given{chosen.length > 0 && ` (${chosen.length})`}
            </Button>
          </>
        }
      >
        {canGive ?? "Doses are recorded for one patient at a time."} Next {DOSE_HORIZON_HOURS} hours
        {later > 0 && `, ${later} due later`}.
      </ListBar>
      {due.length === 0 ? (
        <Nothing>No dose is due in the next {DOSE_HORIZON_HOURS} hours.</Nothing>
      ) : (
        <WorkTable
          label="Medication due"
          minWidth="sm:min-w-[720px]"
          head={
            <>
              <th className={cn(TH, "w-8")}>
                <span className="sr-only">Select</span>
              </th>
              <th className={cn(TH, "w-28 sm:w-56")}>Due</th>
              <th className={TH}>Medication</th>
              <th className={cn(TH, "hidden sm:table-cell")}>Last given</th>
              <th className={TH}>Note</th>
            </>
          }
        >
          {groups.map((g) => {
            const p = patients.get(g.mrn);
            const allergies = p
              ? allergyStatus(
                  p,
                  charted.filter((c) => c.mrn === g.mrn),
                )
              : null;
            const givable = g.doses.filter((d) => !d.blocked);
            return (
              <Fragment key={g.mrn}>
                <tr className="bg-surface-2">
                  <td className={TD}>
                    <input
                      type="checkbox"
                      aria-label={`Select every dose of ${g.mrn} that can be given`}
                      disabled={!!canGive || givable.length === 0}
                      checked={givable.length > 0 && givable.every(isTicked)}
                      onChange={(e) => setTicked(e.target.checked ? givable : [])}
                    />
                  </td>
                  <td colSpan={4} className={TD}>
                    <span className="mr-3 font-semibold">{p?.room ?? "—"}</span>
                    <PatientLink mrn={g.mrn} name={listName(p, g.mrn)} />
                    <span className="ml-3 text-xs">
                      Allergies:{" "}
                      <span
                        className={cn(
                          allergies?.state === "recorded"
                            ? "font-semibold text-critical"
                            : allergies?.state !== "none" && "text-warning",
                        )}
                      >
                        {allergies?.text ?? "not read"}
                      </span>
                    </span>
                  </td>
                </tr>
                {g.doses.map((d) => (
                  <tr key={d.key}>
                    <td className={TD}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${d.medication} for ${d.mrn}`}
                        disabled={!!canGive || !!d.blocked}
                        checked={isTicked(d)}
                        onChange={() => setTicked(toggleDose(chosen, d))}
                      />
                    </td>
                    <td className={TD}>
                      {d.dueAt === null && !d.blocked ? (
                        <span className="text-ink-2">When needed</span>
                      ) : (
                        <Due at={d.dueAt} now={now} />
                      )}
                    </td>
                    <td className={TD}>
                      <span className="font-semibold">{d.medication}</span> {d.detail}
                    </td>
                    <td className={cn(TD, "hidden whitespace-nowrap text-ink-2 sm:table-cell")}>
                      {d.lastGivenAt ? formatCellTime(d.lastGivenAt, now) : "Not yet"}
                    </td>
                    <td className={TD}>{d.blocked ?? (d.kind === "first" ? "First dose" : "")}</td>
                  </tr>
                ))}
              </Fragment>
            );
          })}
        </WorkTable>
      )}

      {never.length > 0 && (
        <>
          <ListBar>
            <ListTitle>Not for administration ({never.length})</ListTitle>
            Held, rejected and home medications cannot be marked given.
          </ListBar>
          <WorkTable
            label="Not for administration"
            head={
              <>
                <th className={TH}>Bed</th>
                <th className={TH}>Patient</th>
                <th className={TH}>Medication</th>
                <th className={TH}>Reason</th>
              </>
            }
          >
            {never.map((d) => (
              <tr key={d.key}>
                <PatientCells mrn={d.mrn} patients={patients} />
                <td className={TD}>
                  <span className="font-semibold">{d.medication}</span> {d.detail}
                </td>
                <td
                  className={cn(
                    TD,
                    !d.blocked?.startsWith("Home") && "font-semibold text-critical",
                  )}
                >
                  {d.blocked ?? "Not for administration"}
                </td>
              </tr>
            ))}
          </WorkTable>
        </>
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
    </>
  );
}

/** What waits for a pharmacist: orders on hold, then the unverified ones. */
export const pharmacyRows = (doses: DoseRow[]) => [
  ...doses.filter((d) => d.blocked?.startsWith("Held")),
  ...doses.filter((d) => d.group === "unverified"),
];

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
  const rows = pharmacyRows(doses);
  return (
    <>
      <ListBar
        right={
          <Button asChild size="sm" variant="outline">
            <Link to="/pharmacy-queue">Open pharmacy queue</Link>
          </Button>
        }
      >
        The time is when the first dose should reach the patient.
      </ListBar>
      {rows.length === 0 ? (
        <Nothing>No order is waiting for verification or on safety hold.</Nothing>
      ) : (
        <WorkTable
          label="Waiting for pharmacy"
          head={
            <>
              <th className={TH}>First dose</th>
              <th className={TH}>Bed</th>
              <th className={TH}>Patient</th>
              <th className={TH}>Medication</th>
              <th className={TH}>Status</th>
            </>
          }
        >
          {rows.map((d) => (
            <tr key={d.key}>
              <td className={TD}>
                <Due at={d.dueAt} now={now} />
              </td>
              <PatientCells mrn={d.mrn} patients={patients} />
              <td className={TD}>
                <span className="font-semibold">{d.medication}</span> {d.detail}
              </td>
              <td className={cn(TD, d.group !== "unverified" && "font-semibold text-critical")}>
                {d.blocked}
              </td>
            </tr>
          ))}
        </WorkTable>
      )}
    </>
  );
}
