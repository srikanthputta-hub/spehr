import { formatDateTime } from "@/lib/format";
import { LabStatusBadge, MedStatusBadge, RadStatusBadge } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { medName, medState } from "@/components/chart/logic/mar";
import { tdClass, thClass } from "@/components/chart/styles";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

interface OrderLine {
  id: string;
  kind: "Medication" | "Laboratory" | "Imaging";
  name: string;
  detail: string;
  status: ReactNode;
  at: string | null;
  by: string | null;
}

/** Every order of the admission with its status, newest first. Values are on the Results tab. */
export function OrderList() {
  const { labs, meds, imaging } = useChart();
  const lines: OrderLine[] = [
    ...(meds.rows ?? [])
      .filter((m) => medState(m.status) !== "home")
      .map((m) => ({
        id: m.id,
        kind: "Medication" as const,
        name: medName(m),
        detail: [m.dose, m.route, m.frequency].filter(Boolean).join(" · "),
        status: <MedStatusBadge status={m.status} />,
        at: m.created_at,
        by: m.ordering_physician,
      })),
    ...(labs.rows ?? []).map((l) => ({
      id: l.id,
      kind: "Laboratory" as const,
      name: l.test_type ?? "Laboratory test",
      detail: "",
      status: <LabStatusBadge status={l.status} />,
      at: l.ordered_at ?? l.created_at,
      by: l.ordered_by,
    })),
    ...(imaging.rows ?? []).map((i) => ({
      id: i.id,
      kind: "Imaging" as const,
      name: i.exam_type ?? "Imaging",
      detail: "",
      status: <RadStatusBadge status={i.status} />,
      at: i.ordered_at ?? i.created_at,
      by: i.requested_by,
    })),
  ].sort((a, b) => Date.parse(b.at ?? "") - Date.parse(a.at ?? "") || 0);
  const sources = [labs, meds, imaging];

  return (
    <DataGate
      data={{
        rows: sources.some((s) => s.rows === null && !s.error) ? null : lines,
        error: sources.find((s) => s.error)?.error ?? null,
        reload: () => sources.forEach((s) => s.reload()),
      }}
      what="Some orders"
      empty="Nothing has been ordered during this admission."
    >
      {(rows) => (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]" data-testid="order-list">
            <thead>
              <tr>
                <th className={thClass}>Order</th>
                <th className={thClass}>Type</th>
                <th className={thClass}>Status</th>
                <th className={thClass}>Ordered</th>
                <th className={thClass}>By</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}-${r.id}`}>
                  <td className={tdClass}>
                    <span className="font-semibold">{r.name}</span>
                    {r.detail && (
                      <span className="block text-[12px] text-muted-foreground">{r.detail}</span>
                    )}
                  </td>
                  <td className={tdClass}>{r.kind}</td>
                  <td className={tdClass}>{r.status}</td>
                  <td className={cn(tdClass, "whitespace-nowrap")}>{formatDateTime(r.at)}</td>
                  <td className={tdClass}>{r.by ?? "Not recorded"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DataGate>
  );
}
