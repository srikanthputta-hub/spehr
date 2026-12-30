import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { MedStatusBadge } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import { medName } from "@/components/chart/logic/mar";
import {
  ORDER_KINDS,
  orderLines,
  testStatus,
  type OrderLine,
} from "@/components/chart/logic/orders";
import { groupClass, tdClass, thClass } from "@/components/chart/styles";
import { Section } from "@/components/chart/WidgetHeader";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Show = "active" | "done" | "all";
const SHOW: { key: Show; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "done", label: "Completed or stopped" },
  { key: "all", label: "All" },
];
const matches = (l: OrderLine, s: Show) => s === "all" || l.open === (s === "active");

/** Every order of the admission by kind, newest first. Values are on the Results tab. */
export function OrderList() {
  const { labs, meds, imaging, openOrders } = useChart();
  const [show, setShow] = useState<Show>("active");
  const lines = orderLines(meds.rows ?? [], labs.rows ?? [], imaging.rows ?? []);
  const shown = lines.filter((l) => matches(l, show));
  const sources = [labs, meds, imaging];

  return (
    <Section
      id="order-list"
      title="Orders"
      actions={
        <span id="place-orders" className="print:hidden">
          <Button size="sm" className="h-6" onClick={openOrders}>
            <Plus aria-hidden /> Place or change orders
          </Button>
        </span>
      }
    >
      <DataGate
        data={{
          rows: sources.some((s) => s.rows === null && !s.error) ? null : lines,
          error: sources.find((s) => s.error)?.error ?? null,
          reload: () => sources.forEach((s) => s.reload()),
        }}
        what="Some orders"
        empty="Nothing has been ordered during this admission."
      >
        {() => (
          <>
            <div
              role="group"
              aria-label="Show orders"
              className="flex flex-wrap gap-1 border-b border-line px-2 py-1 print:hidden"
            >
              {SHOW.map((s) => (
                <Button
                  key={s.key}
                  size="sm"
                  variant={show === s.key ? "default" : "outline"}
                  aria-pressed={show === s.key}
                  onClick={() => setShow(s.key)}
                >
                  {s.label} {lines.filter((l) => matches(l, s.key)).length}
                </Button>
              ))}
            </div>
            {shown.length === 0 ? (
              <EmptyLine>
                {show === "active" ? "No active order." : "No order is completed or stopped."}
              </EmptyLine>
            ) : (
              <div
                className="relative overflow-x-auto"
                tabIndex={0}
                role="region"
                aria-label="Order list"
              >
                <table className="w-full min-w-[720px]" data-testid="order-list">
                  <thead>
                    <tr>
                      <th className={cn(thClass, "w-1/2")}>Order</th>
                      <th className={thClass}>Status</th>
                      <th className={thClass}>Ordered</th>
                      <th className={thClass}>Ordered by</th>
                    </tr>
                  </thead>
                  {ORDER_KINDS.map(({ kind, title }) => {
                    const rows = shown.filter((l) => l.kind === kind);
                    if (rows.length === 0) return null;
                    return (
                      <tbody key={kind}>
                        <tr>
                          <th colSpan={4} scope="rowgroup" className={groupClass}>
                            {title}
                          </th>
                        </tr>
                        {rows.map((l) => (
                          <Line key={l.key} line={l} />
                        ))}
                      </tbody>
                    );
                  })}
                </table>
              </div>
            )}
          </>
        )}
      </DataGate>
    </Section>
  );
}

function Line({ line }: { line: OrderLine }) {
  let order: ReactNode;
  let status: ReactNode;
  if (line.med) {
    const m = line.med;
    order = (
      <>
        <span className="font-semibold">{medName(m)}</span>{" "}
        {[m.dose, m.route, m.frequency, m.duration && `for ${m.duration}`]
          .filter(Boolean)
          .join(" ") || "Dose not recorded"}
      </>
    );
    status = (
      <>
        <MedStatusBadge order={m} />
        {m.verified_by && (
          <span className="text-xs text-ink-3 max-md:hidden"> · verified by {m.verified_by}</span>
        )}
      </>
    );
  } else if (line.labs) {
    order = (
      <span className="font-semibold">
        {line.labs.map((l) => l.test_type ?? "Laboratory test").join(", ")}
      </span>
    );
    status = testStatus(line.labs[0].status);
  } else {
    order = <span className="font-semibold">{line.scan!.exam_type ?? "Imaging"}</span>;
    status = testStatus(line.scan!.status);
  }
  return (
    <tr className="hover:bg-surface-2">
      <td className={tdClass}>{order}</td>
      <td className={cn(tdClass, "text-xs text-ink-2")}>{status}</td>
      <td className={cn(tdClass, "whitespace-nowrap tabular-nums")}>{formatDateTime(line.at)}</td>
      <td className={tdClass}>{line.by ?? "Not recorded"}</td>
    </tr>
  );
}
