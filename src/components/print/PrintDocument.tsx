import type { ReactNode } from "react";
import { SYNTHETIC_FOOTER, facilityAddress } from "@/components/PrintFrame";
import { formatDate, formatDateTime } from "@/lib/format";
import { allergyStatus, type ChartedAllergy } from "@/lib/allergies";
import { bannerAgeSex } from "@/lib/patient-banner";
import { cn } from "@/lib/utils";

export interface PrintPatient {
  mrn: string | null;
  name: string;
  dob?: string | null;
  age?: number | null;
  gender?: string | null;
  room?: string | null;
  facility_name: string;
  admission_time?: string | null;
  discharge_time?: string | null;
  allergies?: string | null;
  environmental_allergies?: string | null;
  /** Active rows of the allergies table; null when they were not read. */
  charted_allergies: ChartedAllergy[] | null;
}

/** The identifiers every printed page must carry, so a loose sheet can be matched to its patient. */
function patientIdentifiers(p: PrintPatient): [string, string][] {
  return [
    ["Patient", p.name],
    ["MRN", p.mrn ?? "—"],
    ["Date of birth", formatDate(p.dob)],
    ["Age / sex", bannerAgeSex(p.age, p.gender)],
    ["Admitted", formatDateTime(p.admission_time)],
    p.discharge_time
      ? ["Discharged", formatDateTime(p.discharge_time)]
      : ["Room", p.room?.trim() || "—"],
    ["Allergies", allergyStatus(p, p.charted_allergies).text],
  ];
}

/**
 * A clinical document: facility letterhead, patient identifiers, content. It is one table because a browser repeats a
 * table's header and footer on every printed page, so each sheet names the patient and says the data is synthetic. Styles for paper are under [data-print-document] in styles.css.
 */
export function PrintDocument({
  title,
  patient,
  notice,
  children,
  className,
}: {
  title: string;
  patient: PrintPatient;
  /** A line under the title that must be read with the document, e.g. that it is a draft. */
  notice?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <table
      role="presentation"
      data-print-document=""
      className={cn(
        "w-full table-fixed border-separate border-spacing-0 text-left text-sm text-ink",
        className,
      )}
    >
      <thead>
        <tr>
          <th className="pb-4 font-normal">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1 border-b-2 border-ink pb-2">
              <div>
                <p className="text-xl font-bold leading-tight">{patient.facility_name}</p>
                <p className="text-xs text-ink-2">{facilityAddress(patient.facility_name)}</p>
              </div>
              <h1 className="text-base font-semibold">{title}</h1>
            </div>
            {notice && <p className="mt-2 text-xs font-semibold text-warning">{notice}</p>}
            <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 border-b border-line-strong pb-2 text-xs sm:grid-cols-4 print:grid-cols-4">
              {patientIdentifiers(patient).map(([label, value]) => (
                <div key={label} className={label === "Allergies" ? "col-span-2" : undefined}>
                  <dt className="text-[11px] text-ink-3">{label}</dt>
                  <dd className="font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td className="align-top" data-print-body="">
            {children}
          </td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td className="pt-6 text-center text-[11px] text-ink-3">{SYNTHETIC_FOOTER}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** A plain ruled table for paper. */
export function PrintTable({
  caption,
  head,
  rows,
  empty,
}: {
  caption: string;
  head: string[];
  rows: { key: string; cells: ReactNode[] }[];
  empty: string;
}) {
  return (
    <section className="mb-6">
      <h2 className="mb-1 text-sm font-bold">{caption}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-2">{empty}</p>
      ) : (
        <div
          role="region"
          aria-label={`${caption}, scrolls sideways`}
          tabIndex={0}
          className="overflow-x-auto print:overflow-visible"
        >
          <table
            aria-label={caption}
            className="w-full min-w-[600px] border-collapse text-[13px] tabular-nums print:min-w-0"
          >
            <thead>
              <tr className="border-b border-ink">
                {head.map((h) => (
                  <th
                    key={h}
                    scope="col"
                    className="whitespace-nowrap py-1 pr-3 text-left text-xs font-semibold"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-line-strong align-top">
                  {r.cells.map((c, i) => (
                    <td key={i} className="py-1.5 pr-3">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
