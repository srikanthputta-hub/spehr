import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { isCriticalFlag, RESULT_FLAG_TEXT } from "@/components/chart/logic/results";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { QueuePatient } from "@/hooks/useQueuePatients";
import { DISABLED_MESSAGE } from "@/hooks/useRolePermissions";
import { supabase } from "@/integrations/supabase/client";
import { formatCellTime, formatDateTime, formatElapsed } from "@/lib/format";
import { labLoincFor } from "@/lib/lab-loinc-map";
import { blankLab, canSimulate, releaseProblem, type LabEntry } from "@/lib/lab-samples";
import { defaultSpecimen, priorityOf } from "@/lib/order-basket";
import { LAB_STATUSES, labOrderState } from "@/lib/order-status";
import { cn } from "@/lib/utils";
import {
  enterValue,
  hasCritical,
  previousValue,
  resultComponents,
  type EarlierResult,
  type LabComponent,
  type LabOrderRow,
} from "./lab-results";
import { Item, PatientSection, PriorityWord } from "./parts";

/** A result that is not released yet. It exists only on this page. */
export interface LabDraft {
  values: LabEntry[];
  /** Complete and waiting for verification; false while it is still being entered. */
  ready: boolean;
}

const EARLIER_LIMIT = 200;

/** The patient's released results: undefined while they are read, null when they could not be. */
function useEarlierResults(mrn: string): EarlierResult[] | null | undefined {
  const [read, setRead] = useState<{ mrn: string; rows: EarlierResult[] | null }>();
  useEffect(() => {
    let current = true;
    void supabase
      .from("lab_orders")
      .select("id, test_type, result_value, results_data, resulted_at, created_at")
      .eq("patient_mrn", mrn)
      .in("status", [...LAB_STATUSES.resulted])
      .order("created_at", { ascending: false })
      .limit(EARLIER_LIMIT)
      .then(({ data, error }) => {
        if (current) setRead({ mrn, rows: error ? null : data });
      });
    return () => {
      current = false;
    };
  }, [mrn]);
  return read?.mrn === mrn ? read.rows : undefined;
}

/** One laboratory order beside the queue: collect the specimen, enter the result, verify and release it, read it. */
export function LabPane({
  order,
  patient,
  draft,
  others,
  now,
  busy,
  can,
  onCollect,
  onDraft,
  onSimulate,
  onRelease,
}: {
  order: LabOrderRow;
  patient: QueuePatient | undefined;
  draft: LabDraft | undefined;
  /** Further tests of this patient that also wait for a specimen. */
  others: LabOrderRow[];
  now: number;
  busy: boolean;
  can: { run: boolean; release: boolean };
  onCollect: () => void;
  onDraft: (draft: LabDraft) => void;
  onSimulate: () => void;
  onRelease: () => void;
}) {
  const sex = patient?.gender;
  const earlier = useEarlierResults(order.patient_mrn);
  const state = labOrderState(order.status);
  const verifying = state === "active" && !!draft?.ready;
  const simulated = canSimulate(order);
  const entry = draft?.values.length ? draft.values : blankLab(order, sex);
  const components = verifying
    ? resultComponents({ ...order, results_data: draft.values }, sex)
    : resultComponents(order, sex);
  const noRight = (allowed: boolean) => (allowed ? undefined : DISABLED_MESSAGE);
  const loinc = labLoincFor(order);
  const releasedReport = (order.result_value ?? "").split("\n").slice(1).join("\n").trim();

  return (
    <>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{order.test_type}</h2>
        <p className="mt-0.5 text-xs text-ink-2">
          <PriorityWord priority={order.priority} />
          {priorityOf(order.priority) !== "Routine" && " · "}
          {state === "waiting"
            ? `Ordered ${formatDateTime(order.created_at)}, waiting ${formatElapsed(order.created_at, now)}`
            : state === "active"
              ? order.collected_at
                ? `Collected ${formatDateTime(order.collected_at)}, ${formatElapsed(order.collected_at, now)} ago`
                : "In process. Collection time not recorded"
              : `Resulted ${formatDateTime(order.resulted_at, { empty: "at a time not recorded" })}`}
        </p>
        {state === "waiting" && (
          <Actions>
            <Button
              size="sm"
              onClick={onCollect}
              disabled={busy || !can.run}
              title={noRight(can.run)}
            >
              Collect specimen
            </Button>
          </Actions>
        )}
        {state === "active" && !verifying && simulated && (
          <Actions>
            <Button
              size="sm"
              onClick={() => onDraft({ values: entry, ready: true })}
              disabled={busy || !can.run || releaseProblem(order, entry) !== null}
              title={noRight(can.run) ?? releaseProblem(order, entry) ?? undefined}
            >
              Send to verification
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={onSimulate}
              disabled={busy || !can.run}
              title={noRight(can.run)}
            >
              Run simulated result
            </Button>
          </Actions>
        )}
        {verifying && (
          <Actions>
            <Button
              size="sm"
              onClick={onRelease}
              disabled={busy || !can.release}
              title={noRight(can.release) ?? "Final: puts the result on the chart"}
            >
              Release result
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onDraft({ ...draft, ready: false })}
              disabled={busy || !can.run}
              title={noRight(can.run)}
            >
              Change values
            </Button>
          </Actions>
        )}
        {components.length > 0 && hasCritical(components) && (
          <p className="mt-2 border-l-[3px] border-critical pl-2 text-sm">
            <strong className="text-critical">Critical result.</strong>{" "}
            {verifying ? (
              "Once released it waits on the clinical worklists until a clinician reads it back."
            ) : (
              <>
                A clinician reads it back and acknowledges it on the{" "}
                <Link
                  to="/worklists"
                  search={{ tab: "critical" }}
                  className="text-teal hover:underline"
                >
                  clinical worklists
                </Link>
                .
              </>
            )}
          </p>
        )}
      </div>

      {state === "active" && !verifying && !simulated && (
        <DetailSection title="Result">
          This test cannot be simulated here. It stays open until the laboratory reports it.
        </DetailSection>
      )}
      {state === "active" && !verifying && simulated && (
        <EntryGrid
          entry={entry}
          previous={(name) => previousCell(name, order, earlier, sex, now)}
          disabled={busy || !can.run}
          onChange={(values) => onDraft({ values, ready: false })}
        />
      )}
      {(verifying || state === "resulted") && (
        <ResultGrid
          title={verifying ? "Result to verify" : "Result"}
          components={components}
          previous={(name) => previousCell(name, order, earlier, sex, now)}
        />
      )}

      <PatientSection order={order} patient={patient} diagnosis={order.clinical_condition} />
      <DetailSection title="Order">
        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 gap-y-px">
          <Item name="Specimen">
            {order.specimen || `Not recorded; usually ${defaultSpecimen(order.test_type)}`}
          </Item>
          <Item name="Ordered">{formatDateTime(order.created_at)}</Item>
          <Item name="Ordered by">{order.requested_by || "Not recorded"}</Item>
          <Item name="Collected">
            {state === "waiting"
              ? "Not yet"
              : formatDateTime(order.collected_at, { empty: "Not recorded" })}
          </Item>
          <Item name="LOINC">
            {loinc ? `${loinc.code} ${loinc.display}` : "No code for this test name"}
          </Item>
        </dl>
      </DetailSection>
      {state === "waiting" && others.length > 0 && (
        <DetailSection title="Also to collect from this patient">
          {others.map((o) => o.test_type).join(", ")}
        </DetailSection>
      )}
      {state === "resulted" && releasedReport && (
        <DetailSection title="Report">
          <p className="whitespace-pre-wrap text-xs text-ink-2">
            {releasedReport.replace(
              "Verified by: Auto Doc Pipeline",
              "Released by the simulation, not by a person",
            )}
          </p>
        </DetailSection>
      )}
    </>
  );
}

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="mt-2 flex flex-wrap gap-2">{children}</div>
);

function Flag({ component: { flag } }: { component: LabComponent }) {
  if (!flag) return null;
  return (
    <strong className={isCriticalFlag(flag) ? "text-critical" : "text-warning"}>
      {RESULT_FLAG_TEXT[flag]}
    </strong>
  );
}

function previousCell(
  name: string,
  order: LabOrderRow,
  earlier: EarlierResult[] | null | undefined,
  sex: string | null | undefined,
  now: number,
): ReactNode {
  if (earlier === undefined) return "Loading…";
  if (earlier === null) return <span className="text-warning">Could not be read</span>;
  const last = previousValue(name, order, earlier, sex);
  // The oldest results are left out of a very long stay, so "none" is said only of a complete list.
  if (!last) return earlier.length < EARLIER_LIMIT ? "None" : "None recent";
  return (
    <>
      {last.text} {last.unit} <Flag component={last} />
      <span className="block text-xs text-ink-3">{formatCellTime(last.at, now)}</span>
    </>
  );
}

const HEAD = "border-b border-line-strong bg-surface-3 px-2 py-1 text-xs font-semibold text-ink-2";
const CELL = "border-b border-line px-2 py-1 align-top first:pl-3 last:pr-3";

function Grid({
  label,
  columns,
  children,
}: {
  label: string;
  columns: string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-left text-sm tabular-nums text-ink">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" className={cn(HEAD, "first:pl-3 last:pr-3")}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function ResultGrid({
  title,
  components,
  previous,
}: {
  title: string;
  components: LabComponent[];
  previous: (name: string) => ReactNode;
}) {
  if (components.length === 0)
    return (
      <DetailSection title={title}>
        <span className="text-warning">The order is marked as resulted but holds no result.</span>
      </DetailSection>
    );
  return (
    <Grid label={title} columns={["Test", "Result", "Reference", "Previous"]}>
      {components.map((c) => (
        <tr key={c.name}>
          <th scope="row" className={cn(CELL, "font-normal")}>
            {c.name}
          </th>
          <td className={cn(CELL, "font-semibold")}>
            {c.text} {c.unit} <Flag component={c} />
          </td>
          <td className={CELL}>{c.ref || "Not given"}</td>
          <td className={cn(CELL, "text-ink-2")}>{previous(c.name)}</td>
        </tr>
      ))}
    </Grid>
  );
}

const ENTRY_FLAG = { H: "H", L: "L", CRITICAL: "CRITICAL", NORMAL: "Normal" };

function EntryGrid({
  entry,
  previous,
  disabled,
  onChange,
}: {
  entry: LabEntry[];
  previous: (name: string) => ReactNode;
  disabled: boolean;
  onChange: (values: LabEntry[]) => void;
}) {
  const set = (at: number, value: string, critical: boolean) =>
    onChange(entry.map((line, i) => (i === at ? enterValue(line, value, critical) : line)));
  return (
    <Grid label="Result entry" columns={["Test", "Result", "Flag", "Previous"]}>
      {entry.map((line, i) => (
        <tr key={line.test}>
          <th scope="row" className={cn(CELL, "font-normal")}>
            {line.test}
            <span className="block text-xs text-ink-3">{line.range}</span>
          </th>
          <td className={CELL}>
            <span className="flex items-center gap-1.5">
              <Input
                aria-label={`${line.test}, ${line.unit}`}
                inputMode="decimal"
                value={line.value}
                disabled={disabled}
                aria-invalid={!!line.value.trim() && !line.flag}
                onChange={(e) => set(i, e.target.value, line.flag === "CRITICAL")}
                className="h-7 w-16 text-right aria-invalid:border-critical"
              />
              <span className="text-xs text-ink-2">{line.unit}</span>
            </span>
          </td>
          <td className={CELL}>
            <span className={cn("block", line.flag && line.flag !== "NORMAL" && "font-bold")}>
              {line.flag ? ENTRY_FLAG[line.flag] : line.value.trim() ? "Not a number" : ""}
            </span>
            {(line.flag === "H" || line.flag === "L" || line.flag === "CRITICAL") && (
              <label className="flex items-center gap-1 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={line.flag === "CRITICAL"}
                  disabled={disabled}
                  onChange={(e) => set(i, line.value, e.target.checked)}
                />
                Critical
              </label>
            )}
          </td>
          <td className={cn(CELL, "text-ink-2")}>{previous(line.test)}</td>
        </tr>
      ))}
    </Grid>
  );
}
