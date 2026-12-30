import { useMemo, useState } from "react";
import { ResultValue } from "@/components/chart/badges";
import { useChart, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate, EmptyLine } from "@/components/chart/DataGate";
import { FlagLegend, Flowsheet } from "@/components/chart/Flowsheet";
import { resultColumns } from "@/components/chart/logic/flowsheet";
import { testStatus } from "@/components/chart/logic/orders";
import {
  buildAnalytes,
  groupByPanel,
  RESULT_FLAG_TEXT,
  type Analyte,
  type ResultPoint,
} from "@/components/chart/logic/results";
import { TrendPane, WithPane } from "@/components/chart/TrendPane";
import { Section } from "@/components/chart/WidgetHeader";
import { formatCellTime, formatDate, formatDateTime, formatTime } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { resultForSex } from "@/lib/sex-specific-labs";
import { cn } from "@/lib/utils";

const clock = (t: number) => formatTime(t).replace(" UTC", "");

const trendPoints = (a: Analyte) =>
  a.points
    .filter((p) => p.value !== null && p.at)
    .map((p) => ({
      t: Date.parse(p.at!),
      value: p.value!,
      flag: p.flag ? RESULT_FLAG_TEXT[p.flag] : "",
    }));

/** The report is one line of value, flag and range, all of which already stand beside it. */
const saysNoMore = (p: ResultPoint) =>
  p.value !== null &&
  /^[^[\n]*\[[A-Za-z ]+\]\s*\((?:reference|ref)[^)\n]*\)$/i.test((p.row.result_value ?? "").trim());

/** Released results by collection. A test opens its trend, a value its report. `panel` narrows it to one group. */
export function ResultsReview({ panel }: { panel?: string }) {
  const { labs, results, patient } = useChart();
  const now = useMinuteClock();
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [open, setOpen] = useState<{ test: string; result: string | null } | null>(null);
  const analytes = useMemo(
    () => buildAnalytes(results ?? [], patient.gender).filter((a) => !panel || a.panel === panel),
    [results, patient.gender, panel],
  );
  const flagged = analytes.filter((a) => a.points.some((p) => p.flag));
  const shown = flaggedOnly ? flagged : analytes;
  const columns = resultColumns(shown);
  const chosen = shown.find((a) => a.key === open?.test);
  const waiting = (labs.rows ?? []).filter((l) =>
    ["Ordered", "In progress"].includes(testStatus(l.status)),
  );

  return (
    <Section
      title={panel ?? "Laboratory results"}
      actions={
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink">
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
        data={{ ...labs, rows: results && analytes }}
        what="Laboratory results"
        empty={
          panel
            ? "No result of this group has been released for this patient."
            : "No laboratory result has been released for this patient."
        }
      >
        {() =>
          shown.length === 0 ? (
            <EmptyLine>Every released result is within its reference range.</EmptyLine>
          ) : (
            <WithPane
              pane={
                chosen && (
                  <TestPane analyte={chosen} result={open!.result} onClose={() => setOpen(null)} />
                )
              }
            >
              <Flowsheet
                label="Laboratory results"
                testId="results-review"
                nameHeader="Test"
                columns={columns.map((c, i) => ({
                  key: String(i),
                  day: c.to === null ? "Time not" : formatDate(c.to).slice(0, 6),
                  time:
                    c.to === null
                      ? "recorded"
                      : c.from !== null && clock(c.from) !== clock(c.to)
                        ? `${clock(c.from)}–${clock(c.to)}`
                        : clock(c.to),
                }))}
                groups={groupByPanel(shown).map((g) => ({
                  title: panel ? null : g.panel,
                  rows: g.analytes.map((a) => ({
                    key: a.key,
                    name: a.name,
                    unit: a.latest.unit,
                    ref: a.latest.ref,
                    cells: columns.map((c) => {
                      const p = c.cells.get(a.key);
                      return p
                        ? {
                            id: p.row.id,
                            text: p.text,
                            flag: p.flag,
                            about: `Report of ${a.name}, ${formatDateTime(p.at, { empty: "time not recorded" })}`,
                          }
                        : null;
                    }),
                  })),
                }))}
                selected={chosen?.key ?? null}
                onRow={(test) =>
                  setOpen(open?.test === test && !open.result ? null : { test, result: null })
                }
                onCell={(test, result) => setOpen({ test, result })}
              />
              <FlagLegend>Choose a test for its trend, a value for its report.</FlagLegend>
            </WithPane>
          )
        }
      </DataGate>
      {waiting.length > 0 && !panel && (
        <p className="border-t border-line px-2 py-1 text-xs text-ink-2">
          <span className="font-semibold">Waiting for a result:</span>{" "}
          {waiting
            .map(
              (l) =>
                `${l.test_type ?? "Test"} (${testStatus(l.status).toLowerCase()} ${formatCellTime(l.ordered_at ?? l.created_at, now)})`,
            )
            .join(", ")}
        </p>
      )}
    </Section>
  );
}

/** One test: its trend, then every result with who ordered it and the report as the laboratory wrote it. */
function TestPane({
  analyte: a,
  result,
  onClose,
}: {
  analyte: Analyte;
  /** The result whose value was chosen; its report is marked. */
  result: string | null;
  onClose: () => void;
}) {
  const { patient } = useChart();
  const loinc = labLoincFor(a.latest.row);
  return (
    <TrendPane
      title={a.name}
      reference={`${a.latest.ref ? `Reference ${a.latest.ref} ${a.latest.unit}` : "No reference range given"} · ${loinc ? `LOINC ${loinc.code}` : "Not coded"}`}
      points={trendPoints(a)}
      ranges={[a.latest.range]}
      unit={a.latest.unit}
      names={[a.name]}
      onClose={onClose}
    >
      <ul data-testid="test-reports">
        {[...a.points].reverse().map((p) => (
          <li
            key={p.row.id}
            aria-current={p.row.id === result || undefined}
            className={cn(
              "border-b border-line px-3 py-1.5 text-sm last:border-0",
              p.row.id === result && "bg-teal-soft",
            )}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <ResultValue result={p} />
              <span className="text-xs tabular-nums text-ink-2">
                {formatDateTime(p.at, { empty: "Time not recorded" })}
              </span>
            </div>
            {!saysNoMore(p) && (
              <p className="whitespace-pre-wrap text-xs text-ink-2">
                {resultForSex(p.row.test_type, p.row.result_value, patient.gender)}
              </p>
            )}
            <p className="text-xs text-ink-3">
              {testStatus(p.row.status)} · Ordered by {p.row.ordered_by ?? "not recorded"}
            </p>
          </li>
        ))}
      </ul>
    </TrendPane>
  );
}
