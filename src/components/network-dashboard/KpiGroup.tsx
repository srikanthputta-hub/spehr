import { Children, isValidElement, useState, type ComponentProps, type ReactNode } from "react";
import { CardTools, DataTable } from "./CardTools";
import { nodeText, type TableData } from "./export";
import { KpiCard } from "./KpiCard";

/** The figures as a table, read from the cards themselves so the two can never differ. */
export function kpiTable(children: ReactNode): TableData {
  const cards = Children.toArray(children).flatMap((c) =>
    isValidElement<ComponentProps<typeof KpiCard>>(c) && c.type === KpiCard ? [c.props] : [],
  );
  const trend = cards.some((c) => c.spark);
  return {
    head: ["Figure", "Value", "Unit", "Note", ...(trend ? ["Trend, oldest first"] : [])],
    rows: cards.map((c) => [
      c.label,
      c.value,
      c.unit ?? "",
      [c.tag, nodeText(c.note).trim()].filter(Boolean).join(". "),
      ...(trend ? [(c.spark ?? []).map((n) => Math.round(n * 100) / 100).join(" ")] : []),
    ]),
  };
}

/** A row of KpiCards with one pair of table and CSV buttons for all of them. */
export function KpiGroup({
  className = "col-span-12",
  grid = "grid-cols-2 min-[640px]:grid-cols-3 min-[1100px]:grid-cols-6",
  children,
}: {
  className?: string;
  grid?: string;
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const table = kpiTable(children);
  return (
    <section aria-label="Key figures" className={`flex min-w-0 flex-col ${className}`}>
      <div className="nd-tools flex min-h-7 items-center justify-between border border-b-0 border-nd-line bg-surface-3 px-2 py-0.5">
        <h2 className="text-sm font-semibold">Key figures</h2>
        <CardTools
          title="Key figures"
          table={table}
          shown={asTable}
          onToggle={() => setAsTable(!asTable)}
        />
      </div>
      {asTable ? (
        <div className="flex-1 border border-nd-line bg-nd-card">
          <DataTable title="Key figures" table={table} />
        </div>
      ) : (
        <div className={`grid flex-1 border-l border-t border-nd-line bg-nd-card ${grid}`}>
          {children}
        </div>
      )}
    </section>
  );
}
