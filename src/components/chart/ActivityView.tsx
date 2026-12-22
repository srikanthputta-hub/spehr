import { Activity } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { presentingComplaint } from "@/lib/clinical-scenarios";
import { formatDateTime } from "@/lib/format";
import { WidgetHeader } from "@/components/chart/WidgetHeader";
import { useLabs, useMeds, useNotes } from "@/components/chart/chart-data";
import { widgetBox } from "@/components/chart/styles";
import type { PatientRecord } from "@/components/chart/types";

export function ActivityView({ mrn, patient }: { mrn: string; patient: PatientRecord }) {
  const labs = useLabs(mrn, patient.chief_complaint);
  const meds = useMeds(patient.id, patient.mrn, patient.chief_complaint);
  const [notes] = useNotes(mrn, 0);

  type Item = { ts: string | null; type: string; title: string; detail: string };
  const items: Item[] = [];
  if (patient.admission_time) {
    items.push({
      ts: patient.admission_time,
      type: "Admission",
      title: "Patient admitted to ED",
      detail: `${presentingComplaint(patient.chief_complaint) || "—"} · ${patient.room ?? "—"}`,
    });
  }
  (meds ?? []).forEach((m) =>
    items.push({
      ts: m.administered_at ?? m.created_at,
      type: "Medication",
      title: m.medication_name ?? m.drug_name ?? m.medication ?? "Medication",
      detail: `${m.dose ?? ""} ${m.route ?? ""} · ${m.status ?? ""}`,
    }),
  );
  (labs ?? []).forEach((l) =>
    items.push({
      ts: l.created_at,
      type: "Lab",
      title: l.test_type ?? "Lab",
      detail: l.result_value ?? "—",
    }),
  );
  (notes ?? []).forEach((n) =>
    items.push({
      ts: n.signed_at,
      type: "Note",
      title: n.note_type ?? "Note",
      detail: `${n.author_name ?? ""} ${n.author_role ?? ""}`,
    }),
  );
  items.sort((a, b) => new Date(b.ts ?? 0).getTime() - new Date(a.ts ?? 0).getTime());

  const colorFor = (t: string) =>
    t === "Admission"
      ? "bg-indigo-100 text-indigo-800 ring-indigo-300"
      : t === "Medication"
        ? "bg-emerald-100 text-emerald-800 ring-emerald-300"
        : t === "Lab"
          ? "bg-blue-100 text-blue-800 ring-blue-300"
          : "bg-slate-100 text-slate-700 ring-slate-300";

  return (
    <div className={widgetBox}>
      <WidgetHeader
        title="Encounter Activity Timeline"
        icon={<Activity className="h-3.5 w-3.5" />}
      />
      {items.length === 0 ? (
        <EmptyState description="No admission, medication, lab, or note events yet — this timeline fills in as care events happen." />
      ) : (
        <ol className="divide-y divide-slate-200">
          {items.map((it, i) => (
            <li
              key={i}
              className="grid grid-cols-[160px_90px_1fr] gap-2 px-3 py-2 text-[12px] items-start"
            >
              <span className="font-mono text-[10.5px] text-slate-600">
                {formatDateTime(it.ts)}
              </span>
              <span
                className={`inline-flex justify-center rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1 ${colorFor(it.type)}`}
              >
                {it.type}
              </span>
              <div>
                <div className="font-semibold text-slate-800">{it.title}</div>
                <div className="text-slate-600 text-[11.5px]">{it.detail}</div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
