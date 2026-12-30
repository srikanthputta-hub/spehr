import { useMemo, useState } from "react";
import { useChart, useChartVitals } from "@/components/chart/chart-context";
import { EmptyLine } from "@/components/chart/DataGate";
import { FlagLegend, Flowsheet, type FlowRow } from "@/components/chart/Flowsheet";
import {
  FLOWSHEET_VITALS,
  MAX_TREND_HOURS,
  stayHours,
  vitalPoints,
  vitalRanges,
  vitalsSeries,
} from "@/components/chart/logic/trend";
import { TrendPane, WithPane } from "@/components/chart/TrendPane";
import { Section } from "@/components/chart/WidgetHeader";
import { Button } from "@/components/ui/button";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import {
  FLAG_TEXT,
  fToC,
  VITAL_INFO,
  vitalFlag,
  vitalValue,
  type VitalKey,
  type VitalsReading,
} from "@/lib/vitals";

const WINDOWS = [4, 12, 24, MAX_TREND_HOURS];

/** Temperature is read in both units, so it has a line for each. */
const CELSIUS = "temp-c";
const cToText = (range: string) =>
  range
    .split("–")
    .map((f) => fToC(Number(f)).toFixed(1))
    .join("–");

function vitalRow(series: VitalsReading[], key: VitalKey | typeof CELSIUS): FlowRow {
  const k = key === CELSIUS ? "temp" : key;
  const info = VITAL_INFO[k];
  const celsius = key === CELSIUS;
  return {
    key,
    name: info.label,
    unit: celsius ? "°C" : info.unit,
    ref: celsius ? cToText(info.range) : info.range,
    cells: series.map((r) => ({
      id: r.at,
      text: celsius ? fToC(r.tempF).toFixed(1) : vitalValue(r, k),
      flag: vitalFlag(r, k),
      about: `${info.label}, ${formatDateTime(r.at)}`,
    })),
  };
}

/** Vital signs by the hour, newest first. A vital sign opens its trend. */
export function VitalsFlowsheet() {
  const { patient, dischargedAt } = useChart();
  const { now, latest } = useChartVitals();
  const [hours, setHours] = useState(12);
  const [open, setOpen] = useState<VitalKey | null>(null);
  const series = useMemo(
    () => vitalsSeries(patient, now, hours, latest),
    [patient, now, hours, latest],
  );
  const newestFirst = useMemo(() => [...series].reverse(), [series]);
  const stay = stayHours(patient.admission_time, now);

  return (
    <Section
      title="Vital signs"
      actions={
        <div role="group" aria-label="Period" className="flex gap-1">
          {WINDOWS.filter((w, i) => i === 0 || stay > WINDOWS[i - 1]).map((w) => (
            <Button
              key={w}
              size="sm"
              variant={hours === w ? "default" : "outline"}
              className="h-6"
              aria-pressed={hours === w}
              onClick={() => setHours(w)}
            >
              {w} h
            </Button>
          ))}
        </div>
      }
    >
      {series.length === 0 ? (
        <EmptyLine>No reading yet.</EmptyLine>
      ) : (
        <WithPane
          pane={
            open && (
              <TrendPane
                title={VITAL_INFO[open].label}
                reference={`Reference ${VITAL_INFO[open].range} ${VITAL_INFO[open].unit}`}
                points={vitalPoints(series, open).map((p) => ({
                  ...p,
                  flag: p.flag ? FLAG_TEXT[p.flag] : "",
                  marks: p.parts && {
                    value: p.parts.value ? FLAG_TEXT[p.parts.value] : "",
                    second: p.parts.second ? FLAG_TEXT[p.parts.second] : "",
                  },
                }))}
                ranges={vitalRanges(open)}
                unit={VITAL_INFO[open].unit}
                names={open === "bp" ? ["Systolic", "Diastolic"] : [VITAL_INFO[open].label]}
                onClose={() => setOpen(null)}
              />
            )
          }
        >
          <Flowsheet
            label="Vital signs"
            testId="flowsheet"
            nameHeader="Vital sign"
            columns={newestFirst.map((r) => ({
              key: r.at,
              day: formatDate(r.at).slice(0, 6),
              time: formatTime(r.at).replace(" UTC", ""),
            }))}
            groups={[
              {
                title: null,
                rows: [...FLOWSHEET_VITALS, CELSIUS as typeof CELSIUS].map((k) =>
                  vitalRow(newestFirst, k),
                ),
              },
            ]}
            selected={open}
            onRow={(k) => {
              const vital = k === CELSIUS ? "temp" : (k as VitalKey);
              setOpen(open === vital ? null : vital);
            }}
          />
          <FlagLegend>
            Hourly since admission ({formatDateTime(patient.admission_time)})
            {dischargedAt !== null && `, ending at discharge (${formatDateTime(dischargedAt)})`}.
          </FlagLegend>
        </WithPane>
      )}
    </Section>
  );
}
