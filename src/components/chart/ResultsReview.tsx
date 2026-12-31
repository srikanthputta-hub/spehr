import { Fragment, useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { resultForSex } from "@/lib/sex-specific-labs";
import { LabStatusBadge, refText, ResultValue } from "@/components/chart/badges";
import { useChart } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import {
  buildAnalytes,
  groupByPanel,
  isCriticalFlag,
  RESULT_FLAG_TEXT,
  type Analyte,
} from "@/components/chart/logic/results";
import { direction } from "@/components/chart/logic/trend";
import { Sparkline } from "@/components/chart/Sparkline";
import { tdClass, thClass } from "@/components/chart/styles";
import { TrendChart } from "@/components/chart/TrendChart";
import { Card } from "@/components/chart/WidgetHeader";
import { cn } from "@/lib/utils";

const COLS = 5;

function numeric(a: Analyte) {
  return a.points
    .filter((p) => p.value !== null && p.at)
    .map((p) => ({
      t: Date.parse(p.at!),
      value: p.value!,
      flag: p.flag ? RESULT_FLAG_TEXT[p.flag] : "",
    }));
}

function AnalyteRow({ a }: { a: Analyte }) {
  const { patient } = useChart();
  const [open, setOpen] = useState(false);
  const r = a.latest;
  const points = numeric(a);
  const way = direction(points.map((p) => p.value));
  const loinc = labLoincFor(r.row);
  const detailId = `result-${r.row.id}`;
  return (
    <Fragment>
      <tr
        className={cn(isCriticalFlag(r.flag) && "bg-critical-soft")}
        data-flag={r.flag ?? undefined}
        data-testid="analyte-row"
      >
        <td className={cn(tdClass, "p-0")}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((v) => !v)}
            className="flex w-full items-center gap-1 px-2 py-1.5 text-left font-semibold hover:underline"
          >
            <ChevronRight
              className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
              aria-hidden
            />
            {a.name}
          </button>
        </td>
        <td className={tdClass}>
          <ResultValue result={r} />
          <span className="block text-[11px] text-muted-foreground md:hidden">{refText(r)}</span>
        </td>
        <td className={cn(tdClass, "hidden whitespace-nowrap md:table-cell")}>
          {r.ref ? `${r.ref}${r.unit ? ` ${r.unit}` : ""}` : "Not given"}
        </td>
        <td className={tdClass}>
          {points.length > 1 ? (
            <div className="flex items-center gap-2">
              <Sparkline
                data={points}
                range={r.range}
                label={`${a.name}: ${points.length} results, ${way}`}
              />
              <span className="whitespace-nowrap text-[12px] text-muted-foreground">
                {way}
                {a.change !== null && a.change !== 0 && ` (${a.change > 0 ? "+" : ""}${a.change})`}
              </span>
            </div>
          ) : (
            <span className="text-[12px] text-muted-foreground">One result</span>
          )}
        </td>
        <td className={cn(tdClass, "whitespace-nowrap text-muted-foreground")}>
          {formatDateTime(r.at)}
        </td>
      </tr>
      {open && (
        <tr id={detailId}>
          <td colSpan={COLS} className="border-b border-border bg-muted/40 p-3">
            {points.length > 1 && (
              <div className="mb-3 max-w-2xl">
                <TrendChart points={points} ranges={[r.range]} unit={r.unit} names={[a.name]} />
              </div>
            )}
            <div className="mb-2 text-[12px] text-muted-foreground">
              LOINC: {loinc ? `${loinc.code} ${loinc.display}` : "not coded"}
            </div>
            <ul className="space-y-2">
              {[...a.points].reverse().map((p) => (
                <li
                  key={p.row.id}
                  className="rounded-md border border-border bg-card p-2 text-[13px]"
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-muted-foreground">{formatDateTime(p.at)}</span>
                    <ResultValue result={p} />
                    <LabStatusBadge status={p.row.status} />
                    <span className="text-muted-foreground">
                      Ordered by {p.row.ordered_by ?? "not recorded"}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-[12px] text-muted-foreground">
                    {resultForSex(p.row.test_type, p.row.result_value, patient.gender)}
                  </p>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/** Released results by panel, one line per test with its trend; a line opens to the chart and the full reports. */
export function ResultsReview() {
  const { labs, results, patient } = useChart();
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const analytes = useMemo(
    () => buildAnalytes(results ?? [], patient.gender),
    [results, patient.gender],
  );
  const flagged = analytes.filter((a) => a.points.some((p) => p.flag));
  const groups = groupByPanel(flaggedOnly ? flagged : analytes);
  return (
    <Card
      id="laboratory"
      title="Laboratory results"
      actions={
        <label className="flex items-center gap-1.5 text-[12px] text-foreground">
          <input
            type="checkbox"
            checked={flaggedOnly}
            onChange={(e) => setFlaggedOnly(e.target.checked)}
          />
          Out of range only ({flagged.length})
        </label>
      }
    >
      <DataGate
        data={{ ...labs, rows: results }}
        what="Laboratory results"
        empty="No laboratory result has been released for this patient."
      >
        {() =>
          groups.length === 0 ? (
            <EmptyLine>Every released result is within its reference range.</EmptyLine>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px]" data-testid="results-review">
                <thead>
                  <tr>
                    <th className={thClass}>Test</th>
                    <th className={thClass}>Latest result</th>
                    <th className={cn(thClass, "hidden md:table-cell")}>Reference range</th>
                    <th className={thClass}>Trend this admission</th>
                    <th className={thClass}>Released</th>
                  </tr>
                </thead>
                {groups.map((g) => (
                  <tbody key={g.panel}>
                    <tr>
                      <th
                        colSpan={COLS}
                        scope="rowgroup"
                        className="border-b border-border bg-muted/60 px-2 py-1 text-left text-[12px] font-semibold"
                      >
                        {g.panel}
                      </th>
                    </tr>
                    {g.analytes.map((a) => (
                      <AnalyteRow key={a.key} a={a} />
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          )
        }
      </DataGate>
    </Card>
  );
}
