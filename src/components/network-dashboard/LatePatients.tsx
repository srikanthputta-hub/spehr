import type { PageProps } from "./DashboardView";
import { int } from "./format";
import { ReportTable } from "./ReportTable";
import { FACILITIES } from "./tokens";

/**
 * Patients past their target discharge, by name. The source lists them first and by the page, so a long list stops at
 * the first page and says so; the Patients button has the rest.
 */
export function LatePatients({
  patients,
  onPatient,
  onPatients,
  late,
}: PageProps & { /** all of them, from the census */ late: number }) {
  const rows = patients?.data?.rows.filter((r) => r.late);
  return (
    <ReportTable
      title="Patients past target discharge"
      className="col-span-12"
      sub={
        <>
          {rows && rows.length < late && `First ${rows.length} of ${int(late)}. `}
          Select a patient to open the chart.{" "}
          <button
            type="button"
            className="rounded font-semibold text-nd-accent hover:underline"
            onClick={() => onPatients(null)}
          >
            All admitted patients
          </button>
        </>
      }
      table={
        rows && {
          head: ["Patient", "MRN", "Facility", "Room", "Department", "Payer", "Hours in bed"],
          rows: rows.map((r) => [
            r.name,
            r.mrn,
            FACILITIES.find((x) => x.name === r.fac)?.short ?? r.fac,
            r.room ?? "",
            r.dept,
            r.payer,
            Number(Number(r.hrs).toFixed(1)),
          ]),
        }
      }
      cell={(i, c) =>
        c === 0 ? (
          <a
            href={`/patient/${encodeURIComponent(rows![i].mrn)}`}
            className="hover:underline"
            onClick={(e) => {
              // a new tab or window stays the browser's business
              if (!onPatient || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onPatient(rows![i].mrn);
            }}
          >
            {rows![i].name}
          </a>
        ) : undefined
      }
      empty={
        rows
          ? "No patient in this selection is past target discharge."
          : patients?.failed
            ? "The patient list could not be loaded. Retrying."
            : "Loading patients…"
      }
    />
  );
}
