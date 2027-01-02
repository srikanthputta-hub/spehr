import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useNetworkPatients } from "@/hooks/useNetworkData";
import { PATIENT_PAGE_SIZE } from "@/lib/network-dashboard.functions";
import type { FacilityKey } from "@/lib/network-dashboard-search";
import { FACILITIES } from "./tokens";
import { Swatch } from "./ChartCard";
import type { Filters } from "./store";
import { plural } from "./format";

/** Drill-through list. `facilities` overrides the page filter when the reader came from an attention item. */
export function PatientDrawer({
  open,
  onClose,
  filters,
  facilities,
  container,
}: {
  open: boolean;
  onClose: () => void;
  filters: Filters;
  facilities: FacilityKey[] | null;
  /** The dashboard root: rendered inside it, the drawer picks up its theme. */
  container: HTMLElement | null;
}) {
  const [offset, setOffset] = useState(0);
  const facs = facilities ?? filters.fac;
  // Attention items count whole facilities, so their list does too.
  const dept = facilities ? null : filters.dept;
  const payer = facilities ? null : filters.payer;
  const scope = [
    facs
      ? FACILITIES.filter((f) => facs.includes(f.key))
          .map((f) => f.short)
          .join(", ")
      : "All facilities",
    dept,
    payer,
  ]
    .filter(Boolean)
    .join(" · ");
  useEffect(() => setOffset(0), [scope, open]);

  const q = useNetworkPatients(
    open
      ? {
          facilities: facs
            ? FACILITIES.filter((f) => facs.includes(f.key)).map((f) => f.name)
            : null,
          department: dept,
          payer,
          offset,
        }
      : null,
  );
  const d = q.data;
  const btn =
    "h-8 rounded-md border border-nd-line bg-nd-card px-3 text-[max(0.78125rem,11px)] font-medium hover:bg-nd-hover disabled:opacity-50";

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex w-[min(720px,96vw)] flex-col overflow-y-auto border-l border-nd-line bg-nd-card p-5 text-[max(0.8125rem,11px)] text-nd-ink shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-[1.0625rem] font-semibold">
                {d ? plural(d.total, "admitted patient") : "Admitted patients"}
              </Dialog.Title>
              <Dialog.Description className="mb-3 text-nd-ink-2">
                {scope}. Past target discharge first. Select a patient to open the chart.
              </Dialog.Description>
            </div>
            <Dialog.Close className={btn} aria-label="Close">
              <X className="h-4 w-4" aria-hidden />
            </Dialog.Close>
          </div>
          {q.isError && (
            <p role="alert" className="mb-3 text-nd-act">
              The patient list could not be loaded.{" "}
              <button
                type="button"
                className="font-semibold underline"
                onClick={() => void q.refetch()}
              >
                Try again
              </button>
            </p>
          )}
          {q.isPending && open && <p className="text-nd-ink-2">Loading patients…</p>}
          {d && d.rows.length === 0 && (
            <p className="text-nd-ink-2">No admitted patient matches these filters.</p>
          )}
          {d && d.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[max(0.78125rem,11px)]">
                <thead className="text-xs text-nd-ink-2">
                  <tr>
                    {["Patient", "Facility", "Department", "Payer", "In bed", "Discharge"].map(
                      (h) => (
                        <th
                          key={h}
                          scope="col"
                          className="border-b border-nd-line-2 whitespace-nowrap py-1.5 pr-3 font-medium"
                        >
                          {h}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r) => {
                    const f = FACILITIES.find((x) => x.name === r.fac);
                    return (
                      <tr
                        key={r.mrn}
                        className="hover:bg-nd-hover [&>*]:border-b [&>*]:border-nd-line [&>*]:py-1.5 [&>*]:pr-3"
                      >
                        <td>
                          <Link
                            to="/patient/$mrn"
                            params={{ mrn: r.mrn }}
                            className="font-medium hover:underline"
                          >
                            {r.name}
                          </Link>
                          <div className="whitespace-nowrap text-[11px] text-nd-ink-2">
                            {r.mrn}
                            {r.room ? `, room ${r.room}` : ""}
                          </div>
                        </td>
                        <td>
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <Swatch color={f?.color ?? "var(--nd-mark)"} />
                            {f?.short ?? r.fac}
                          </span>
                        </td>
                        <td>{r.dept}</td>
                        <td>{r.payer}</td>
                        <td className="whitespace-nowrap tabular-nums">
                          {Number(r.hrs).toFixed(1)} h
                        </td>
                        <td
                          className={`whitespace-nowrap ${r.late ? "font-semibold text-nd-watch" : ""}`}
                        >
                          {r.late ? "Past target" : "On track"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {d && d.total > PATIENT_PAGE_SIZE && (
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                className={btn}
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PATIENT_PAGE_SIZE))}
              >
                Previous
              </button>
              <button
                type="button"
                className={btn}
                disabled={offset + PATIENT_PAGE_SIZE >= d.total}
                onClick={() => setOffset(offset + PATIENT_PAGE_SIZE)}
              >
                Next
              </button>
              <span className="text-xs text-nd-ink-2">
                {offset + 1} to {Math.min(offset + PATIENT_PAGE_SIZE, d.total)} of {d.total}
              </span>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
