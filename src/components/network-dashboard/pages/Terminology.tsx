import { useState } from "react";
import type { ViewMode } from "@/lib/network-dashboard-search";
import type { PageProps } from "../DashboardView";
import { ChartCard } from "../ChartCard";
import { KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { PageGate } from "../PageGate";
import { ReportTable, TableGrid } from "../ReportTable";
import { shareTable } from "../report";
import type { TableData } from "../export";
import { RankedBars } from "../charts/RankedBars";
import { dayLabel, int, pct, plural, utcTime } from "../format";
import {
  coverage,
  gapLabel,
  pipeline,
  readable,
  requestLabel,
  ruleLabel,
  SET_STATE,
  setState,
  stageLabel,
  suggestionLabel,
  terminologySummary,
  topOf,
  kindLabel,
  type RuleKind,
  type SetState,
  type TerminologyData,
  type ValueSet,
} from "../insights";

const day = (iso: string | null) => (iso ? dayLabel(iso) : "");
const link = "rounded text-xs font-semibold text-nd-accent hover:underline";

export function Terminology(p: PageProps) {
  return (
    <PageGate
      load={p.terms}
      what="terminology figures"
      source="nd_terminology"
      onRetry={p.onRetryPage}
    >
      {(t) => <TerminologyBody t={t} view={p.filters.view} onDictionary={p.onDictionary} />}
    </PageGate>
  );
}

const GROUPS: { t: RuleKind; title: string; label: (k: string) => string }[] = [
  { t: "alert", title: "Safety alerts", label: ruleLabel },
  { t: "order_set", title: "Order set suggestions", label: suggestionLabel },
  { t: "care_gap", title: "Care gaps", label: gapLabel },
];

function TerminologyBody({
  t,
  view,
  onDictionary,
}: {
  t: TerminologyData;
  view: ViewMode;
  onDictionary: PageProps["onDictionary"];
}) {
  /** Cross-filter of this page, kept when the reader switches views: only the sets put to this use. */
  const [kind, setKind] = useState<string | null>(null);
  const s = terminologySummary(t);
  const live = t.sets.filter((x) => x.status === "published");
  const shown = kind ? t.sets.filter((x) => x.kinds.includes(kind)) : t.sets;
  const allRead = shown.filter((x) => x.status === "published" && x.reads > 0);
  const read = allRead.slice(0, 14);
  const unread = live.filter((x) => x.reads === 0);
  const since = day(t.tracking_since);
  /** What the 24-hour counts really cover. */
  const alertPeriod = coverage(t.since?.alert, t.as_of, 24) ?? "none recorded yet";
  const firstFired = t.since
    ? ([t.since.alert, t.since.cds].filter((x) => x !== null).sort()[0] ?? null)
    : undefined;
  const firedPeriod = coverage(firstFired, t.as_of, 24) ?? "none recorded yet";
  const setHead = [...SET_HEAD, `Alerts, ${alertPeriod}`];
  const uses = t.uses
    .map((u) => ({ key: u.kind, value: u.n }))
    .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const requests = t.requests
    .map((r) => ({ key: r.status, value: r.n }))
    .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const findings = t.findings.filter(
    (f) => !["resolved", "done", "dismissed"].includes(f.status) && f.n > 0,
  );
  const clear = kind && (
    <button type="button" className={link} onClick={() => setKind(null)}>
      Show all sets
    </button>
  );

  const usesTable: TableData = {
    head: ["Kind", "Uses", "Waiting for a set"],
    rows: uses.map((u) => [
      kindLabel(u.key),
      u.value,
      t.uses.find((x) => x.kind === u.key)!.waiting,
    ]),
  };
  const ruleTable: TableData = {
    head: ["Rule", "Type", "Times", "Value sets"],
    rows: t.rules.map((r) => {
      const g = GROUPS.find((x) => x.t === r.t)!;
      return [g.label(r.k), g.title, r.n, r.ready ? "Published" : "Waiting for a set"];
    }),
  };
  const pipelineTable = shareTable("Stage", "Packets", pipeline(t.packets), stageLabel);
  const requestTable = shareTable("Status", "Requests", requests, requestLabel);
  const triggeredSub = `Alerts, order sets and care gaps by rule, ${firedPeriod}`;
  const requestSub = `${plural(s.requests, "request")}${t.requests_since ? ` since ${day(t.requests_since)}` : ""}`;
  const pipelineSub = (
    <>
      {plural(s.inPipeline, "packet")} in progress and {int(s.finished)} finished, by stage.{" "}
      <button type="button" className={link} onClick={() => onDictionary("autoterm")}>
        Open the authoring board
      </button>
    </>
  );

  if (view === "visuals")
    return (
      <div className="grid grid-cols-12 gap-3">
        <ChartCard
          title="Which value sets are working"
          link="Every value set"
          sub={
            <>
              {topOf(read.length, allRead.length)}Times an engine read the set
              {since && ` since ${since}`}
              {kind && (
                <>
                  . Only sets used as {kindLabel(kind).toLowerCase()}. {clear}
                </>
              )}
            </>
          }
          className="col-span-12 min-[1100px]:col-span-7"
          table={{
            head: ["Value set", "Reads", "Read by"],
            rows: read.map((x) => [x.name, x.reads, x.readers.join(", ")]),
          }}
        >
          <RankedBars
            items={read.map((x) => ({ key: x.name, value: x.reads }))}
            title={(k) => `${k}, read by ${read.find((x) => x.name === k)!.readers.join(", ")}`}
            unit="reads"
            labelWidth={250}
            empty={
              kind
                ? "No engine has read a set with this use yet."
                : "No read recorded yet. An engine records one when it loads a set."
            }
          />
          <p className="mt-2 text-[11.5px] text-nd-ink-2">
            A consumer records a set at most once every 10 minutes, so these are minimums.
          </p>
        </ChartCard>

        <ChartCard
          title="What they are used for"
          sub="Configured uses by kind. Select one to filter the value sets on this page."
          className="col-span-12 min-[1100px]:col-span-5"
          table={usesTable}
        >
          <RankedBars
            items={uses}
            label={kindLabel}
            selected={kind}
            onSelect={(k) => setKind(k === kind ? null : k)}
            unit="uses"
            labelWidth={170}
            action="Filter the value sets"
            empty="No use is configured. Finishing an imported value set in the dictionary adds one."
          />
        </ChartCard>

        <ChartCard
          title="What the value sets triggered"
          sub={triggeredSub}
          className="col-span-12"
          table={ruleTable}
        >
          <div className="grid gap-x-9 gap-y-4 min-[700px]:grid-cols-2 min-[1100px]:grid-cols-3">
            {GROUPS.map((g) => (
              <RuleGroup key={g.t} {...g} rules={t.rules} period={firedPeriod} />
            ))}
          </div>
        </ChartCard>

        <ChartCard
          title="Authoring pipeline"
          sub={pipelineSub}
          className="col-span-12 min-[1100px]:col-span-6"
          table={pipelineTable}
        >
          <RankedBars
            items={pipeline(t.packets)}
            label={stageLabel}
            roomy
            unit="packets"
            labelWidth={150}
            empty="No authoring packet yet. The Auto Terminologist and stewards create them."
          />
        </ChartCard>

        <ChartCard
          title="Requests by status"
          sub={requestSub}
          className="col-span-12 min-[1100px]:col-span-6"
          table={requestTable}
        >
          <RankedBars
            items={requests}
            label={requestLabel}
            roomy
            unit="requests"
            labelWidth={130}
            empty="No request yet. Engines file one when they meet a concept without a value set."
          />
        </ChartCard>
      </div>
    );

  return (
    <div className="grid grid-cols-12 gap-3">
      <KpiGroup grid="grid-cols-2 min-[900px]:grid-cols-4">
        <KpiCard
          label="Published value sets"
          value={int(s.published)}
          note={`${plural(
            live.reduce((n, x) => n + x.codes, 0),
            "code",
          )} in all`}
        />
        <KpiCard
          label="Read by an engine"
          value={int(s.read)}
          unit={`of ${int(s.published)}`}
          note={
            since
              ? `${pct(s.read, s.published)} since tracking began, ${since}`
              : "no read recorded yet"
          }
        />
        <KpiCard
          label="Bound to a consumer"
          value={int(s.bound)}
          unit={`of ${int(s.published)}`}
          note="a part of S.P.E.H.R. looks the set up"
        />
        <KpiCard
          label="With a configured use"
          value={int(s.withUses)}
          unit={`of ${int(s.published)}`}
          note={`${plural(s.uses, "use")} of ${plural(t.uses.length, "kind")}, ${int(s.usesWaiting)} waiting for a set`}
        />
        <KpiCard
          label="In the authoring pipeline"
          value={int(s.inPipeline)}
          note={`packets; ${int(s.finished)} finished, ${int(s.leftPipeline)} withdrawn or rejected`}
        />
        <KpiCard
          label="Waiting for a steward"
          value={int(s.steward)}
          note={`of ${plural(s.requests, "value set request")}`}
        />
        <KpiCard label="Retired sets" value={int(s.retired)} note="kept in the library, not used" />
        <KpiCard
          label="Audit findings open"
          value={int(s.findingsOpen)}
          note={`${int(s.findingsClosed)} closed or dismissed`}
        />
      </KpiGroup>

      <ReportTable
        title="Every value set"
        sub={
          <>
            {kind
              ? `${plural(shown.length, "set")} used as ${kindLabel(kind).toLowerCase()}. `
              : `${plural(t.sets.length, "set")}, most read first. `}
            Reads are counted at most once every 10 minutes per consumer, so they are minimums.{" "}
            {clear}{" "}
            <button type="button" className={link} onClick={() => onDictionary("library")}>
              Open the library
            </button>
          </>
        }
        className="col-span-12"
        table={{
          head: setHead,
          rows: shown.map((x) => [
            x.name,
            SET_STATE[setState(x)],
            x.vocab ?? "",
            x.codes,
            x.bound,
            x.uses,
            x.reads,
            x.last_read ? x.last_read.slice(0, 16).replace("T", " ") : "never",
            x.readers.join(", "),
            x.alerts,
          ]),
        }}
        bars={[6]}
        cell={(i, c) => {
          if (c !== 1) return undefined;
          const state = setState(shown[i]);
          return (
            <span
              className={`whitespace-nowrap rounded px-1.5 py-px text-[11.5px] font-semibold ${PILL[state]}`}
            >
              {SET_STATE[state]}
            </span>
          );
        }}
        empty="No value set in the library has this use yet."
      />
      <TableGrid>
        <ReportTable
          title="What the value sets triggered"
          sub={triggeredSub}
          table={ruleTable}
          bars={[2]}
        />
        <ReportTable
          title="What they are used for"
          sub="Configured uses by kind. Select one to filter the table of value sets."
          table={usesTable}
          bars={[1]}
          row={(i) => ({
            selected: kind === uses[i].key,
            onSelect: () => setKind(kind === uses[i].key ? null : uses[i].key),
          })}
          empty="No use is configured. Finishing an imported value set in the dictionary adds one."
        />
        <ReportTable
          title="Uses waiting for a value set"
          sub="Configured already, but silent until the set they name is published"
          table={{
            head: ["Value set", "Uses", "Kinds", "Authoring stage"],
            rows: t.waiting.map((w) => [
              w.name,
              w.uses,
              w.kinds.map(kindLabel).join(", "),
              w.stage ? stageLabel(w.stage) : "No packet by this name",
            ]),
          }}
          empty="Every configured use has its value set."
        />
        <ChartCard
          title="Check before retiring"
          sub="Published sets no engine has been seen to read, and open audit findings"
          table={{
            head: ["Item", "Detail"],
            rows: [
              ...unread.map((x) => [x.name, whyUnread(x, alertPeriod)]),
              ...findings.map((f) => [readable(f.kind), plural(f.n, "open finding")]),
            ],
          }}
        >
          <ul>
            {unread.map((x) => (
              <li key={x.name} className="border-t border-nd-line py-1.5 first:border-0 first:pt-0">
                <b className="text-[max(0.78125rem,11px)] font-medium">{x.name}</b>
                <p className="text-xs text-nd-ink-2">{whyUnread(x, alertPeriod)}</p>
              </li>
            ))}
            {findings.map((f) => (
              <li key={`${f.kind}-${f.status}`} className="border-t border-nd-line py-1.5">
                <b className="text-[max(0.78125rem,11px)] font-medium text-nd-watch">
                  {plural(f.n, "open finding")}: {readable(f.kind).toLowerCase()}
                </b>
              </li>
            ))}
            <li className="border-t border-nd-line py-1.5 text-xs text-nd-ink-2 first:border-0">
              {!unread.length && "Every published set has been read. "}
              {!findings.length && "No audit finding is open."}
            </li>
          </ul>
        </ChartCard>

        <ReportTable
          title="Authoring pipeline"
          sub={pipelineSub}
          table={pipelineTable}
          sequence
          bars={[1]}
          empty="No authoring packet yet. The Auto Terminologist and stewards create them."
        />
        <ReportTable
          title="Requests by status"
          sub={requestSub}
          table={requestTable}
          bars={[1]}
          empty="No request yet. Engines file one when they meet a concept without a value set."
        />
      </TableGrid>
    </div>
  );
}

const whyUnread = (x: ValueSet, alertPeriod: string) =>
  x.alerts > 0
    ? `In use: ${plural(x.alerts, "alert")} named it, ${alertPeriod}. No read is recorded yet, so do not judge it by that count.`
    : x.bound > 0
      ? `Bound to ${plural(x.bound, "consumer")}, published ${day(x.published)}`
      : `Nothing is bound to it, published ${day(x.published)}`;

function RuleGroup({
  t,
  title,
  label,
  rules,
  period,
}: {
  t: RuleKind;
  title: string;
  label: (k: string) => string;
  rules: TerminologyData["rules"];
  period: string;
}) {
  const mine = rules
    .filter((r) => r.t === t)
    .sort((a, b) => b.n - a.n || label(a.k).localeCompare(label(b.k)));
  const fired = mine.filter((r) => r.n > 0);
  const quiet = mine.filter((r) => r.n === 0 && r.ready);
  const blocked = mine.filter((r) => r.n === 0 && !r.ready);
  return (
    <div>
      <h3 className="mb-1 text-[max(0.78125rem,11px)] font-semibold">{title}</h3>
      {fired.length > 0 ? (
        <RankedBars
          items={fired.map((r) => ({ key: r.k, value: r.n }))}
          label={label}
          unit="times"
          labelWidth={180}
        />
      ) : (
        <p className="text-xs text-nd-ink-2">None, {period}.</p>
      )}
      {quiet.length > 0 && (
        <p className="mt-1.5 text-[11.5px] text-nd-ink-2">
          Ready, did not fire: {quiet.map((r) => label(r.k)).join("; ")}.
        </p>
      )}
      {blocked.length > 0 && (
        <p className="mt-1.5 text-[11.5px] text-nd-ink-2">
          Waiting for a value set: {blocked.map((r) => label(r.k)).join("; ")}.
        </p>
      )}
    </div>
  );
}

const PILL: Record<SetState, string> = {
  read: "bg-success-soft text-nd-good",
  firing: "bg-success-soft text-nd-good",
  bound: "bg-warning-soft text-nd-watch",
  unused: "bg-warning-soft text-nd-watch",
  retired: "bg-nd-mark-soft text-nd-ink-2",
};

const SET_HEAD = [
  "Value set",
  "State",
  "Code system",
  "Codes",
  "Consumers",
  "Uses",
  "Reads",
  "Last read",
  "Read by",
];
