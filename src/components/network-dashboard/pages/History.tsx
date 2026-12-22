import type { ReactNode } from "react";
import type { PageProps } from "../DashboardView";
import { ChartCard, EmptyChart, Legend } from "../ChartCard";
import { KpiCard } from "../KpiCard";
import { KpiGroup } from "../KpiGroup";
import { PageGate } from "../PageGate";
import { RankedBars } from "../charts/RankedBars";
import { TrendChart } from "../charts/history-charts";
import { money, type Cell, type TableData } from "../export";
import { FACILITIES } from "../tokens";
import { int, pct, plural, usd } from "../format";
import { chargeLabel, ruleLabel, type Loaded } from "../insights";
import type { DashboardPage } from "@/lib/network-dashboard-search";
import type { Filters } from "../store";
import { total, type Bar } from "../selectors";
import {
  byFacility,
  byMeasure,
  dimBars,
  dimRatio,
  dimsPeriod,
  facilityHistory,
  facilitySeries,
  historyDelta,
  historyNotes,
  shareTrend,
  spanLabel,
  stamp,
  type DimHistory,
  type FacilityHistory,
  type History as HistoryData,
  type PriorMetric,
  type Series,
  type TrendPoint,
} from "../history";

type HistoryPageProps = Pick<PageProps, "dispatch" | "onRetryPage"> & {
  filters: Filters;
  history?: Loaded<HistoryData>;
  dims?: Loaded<DimHistory>;
};

/** The body of a page when the window is 7 or 30 days. Same page names, different source: the snapshot tables. */
export function History(p: HistoryPageProps) {
  return (
    <PageGate load={p.history} what="history" source="nd_history" onRetry={p.onRetryPage}>
      {(h) =>
        h.points.length ? (
          <Body {...p} h={h} />
        ) : (
          <div className="rounded-lg border border-nd-line bg-nd-card px-6 py-14 text-center">
            <p className="text-base font-semibold">No history recorded yet</p>
            <p className="mx-auto mt-1 max-w-md text-nd-ink-2">
              A snapshot is taken every hour, two minutes past. The 24-hour window shows live
              figures until then.
            </p>
          </div>
        )
      }
    </PageGate>
  );
}

const HALF = "col-span-12 min-[1100px]:col-span-6";
const WIDE = "col-span-12 min-[1100px]:col-span-8";
const SIDE = "col-span-12 min-[1100px]:col-span-4";
const oneDecimal = (n: number) => n.toFixed(1);
const percent = (n: number) => `${Math.round(n)}%`;
const usdTick = (n: number) => (n >= 1000 ? `$${n / 1000}K` : `$${n}`);
const round = (n: number, digits = 1) => Number(n.toFixed(digits));

type Shared = {
  h: HistoryData;
  f: Filters;
  /** facilities in the filter, over the whole span */
  facs: FacilityHistory[];
  /** "27 hours" */
  span: string;
  delta: (k: PriorMetric, good?: "up" | "down") => ReactNode;
  dims: HistoryPageProps["dims"];
};

function Body({ h, filters: f, dims, dispatch }: HistoryPageProps & { h: HistoryData }) {
  const all = facilityHistory(h);
  const facs = all.filter((x) => !f.fac || f.fac.includes(x.key));
  const notes = historyNotes(h);
  const s: Shared = {
    h,
    f,
    facs,
    span: spanLabel(h),
    dims,
    delta: (k, good) => {
      const d = historyDelta(h, f, k);
      if (d === null) return `No earlier ${h.days} days to compare`;
      const tone =
        !good || d === 0
          ? "text-nd-ink"
          : d > 0 === (good === "up")
            ? "text-nd-good"
            : "text-nd-act";
      return (
        <>
          <span className={`font-semibold ${tone}`}>
            {d !== 0 && <span aria-hidden>{d > 0 ? "▲ " : "▼ "}</span>}
            <span className="sr-only">{d > 0 ? "up " : d < 0 ? "down " : ""}</span>
            {Math.abs(d)}%
          </span>{" "}
          vs the {h.days} days before
        </>
      );
    },
  };
  const Page = PAGE[f.page];
  return (
    <>
      <div className="mb-3 text-xs text-nd-ink-2">
        <p>
          {stamp(h.from!)} to {stamp(h.to!)} UTC,{" "}
          {h.step === 1 ? "by the hour" : h.step === 24 ? "by UTC day" : `by ${h.step} hours`}, from
          hourly snapshots.
          {(f.dept || f.payer) && " Department and payer filters do not apply to history."}
        </p>
        {notes.length > 0 && (
          <p role="status" className="mt-1.5 rounded-md bg-warning-soft px-3 py-1.5 text-nd-watch">
            {notes.join(" ")}
          </p>
        )}
      </div>
      <div className="grid grid-cols-12 gap-3">
        <Page {...s} />
        <FacilityTable
          rows={all}
          page={f.page}
          active={f.fac}
          span={s.span}
          onSelect={(key) => dispatch({ type: "focusFacility", key })}
        />
      </div>
    </>
  );
}

/* ---------- pages ---------- */
const PAGE: Record<DashboardPage, (s: Shared) => ReactNode> = {
  exec: Overview,
  flow: Movement,
  quality: Safety,
  orders: OrderVolumes,
  revenue: Billing,
  compare: Compared,
  terms: () => null, // the terminology page has no time window
};

function Overview(s: Shared) {
  return (
    <>
      <KpiGroup>
        {volume(s, "Admissions", "adm")}
        {volume(s, "Discharges", "dis", "up")}
        {stay(s)}
        {occupancy(s)}
        {billedCard(s)}
        {collectedCard(s)}
      </KpiGroup>
      <CensusCard s={s} />
      <DimCard s={s} title="Admissions by department" dim="department" metric="admissions" />
      <InOutCard s={s} />
      <DimCard s={s} title="Admissions by payer" dim="payer" metric="admissions" />
    </>
  );
}

function Movement(s: Shared) {
  const adm = total(s.facs, (x) => x.adm);
  const dis = total(s.facs, (x) => x.dis);
  const recall = total(s.facs, (x) => x.recall);
  const census = total(s.facs, (x) => x.census);
  const overdue = total(s.facs, (x) => x.overdue);
  return (
    <>
      <KpiGroup>
        {volume(s, "Admissions", "adm")}
        {volume(s, "Discharges", "dis", "up")}
        <KpiCard
          label={`Net flow, ${s.span}`}
          value={`${adm > dis ? "+" : ""}${int(adm - dis)}`}
          note={`${int(adm)} in, ${int(dis)} out`}
        />
        {occupancy(s)}
        <KpiCard
          label="Past target discharge, average"
          value={pct(overdue, census)}
          note={`${oneDecimal(overdue)} of ${oneDecimal(census)} patients at a time`}
        />
        <KpiCard
          label={`Returning patients, ${s.span}`}
          value={pct(recall, adm)}
          note={`${plural(recall, "recall visit")} admitted`}
        />
      </KpiGroup>
      <InOutCard s={s} />
      <ShareCard
        s={s}
        title="Past target discharge"
        sub="Share of patients in a bed who are past their target"
        points={shareTrend(
          s.h,
          s.f,
          (p) => p.overdue,
          (p) => p.census,
        )}
        className={SIDE}
      />
      <CensusCard s={s} className="col-span-12" />
    </>
  );
}

function Safety(s: Shared) {
  const inv = total(s.facs, (x) => x.inv);
  const r69 = total(s.facs, (x) => x.r69);
  return (
    <>
      <KpiGroup grid="grid-cols-2 min-[1100px]:grid-cols-4">
        {volume(s, "Safety alerts", "alerts")}
        <KpiCard
          label="Waiting for review, last snapshot"
          value={int(total(s.facs, (x) => x.alerts_open))}
          note={`at ${stamp(s.h.to!)} UTC`}
        />
        <KpiCard
          label={`Critical lab results, ${s.span}`}
          value={int(total(s.facs, (x) => x.critical))}
          note={`of ${plural(
            total(s.facs, (x) => x.lab),
            "lab order",
          )}`}
        />
        <KpiCard
          label={`Unspecified diagnosis, ${s.span}`}
          value={pct(r69, inv)}
          note={`${int(r69)} of ${plural(inv, "invoice")}`}
        />
      </KpiGroup>
      <StackCard s={s} title="Safety alerts over time" get={(p) => p.alerts} unit="alerts" />
      <DimCard
        s={s}
        title="Alerts by rule"
        dim="alert_rule"
        metric="alerts"
        label={ruleLabel}
        labelWidth={180}
      />
      <ShareCard
        s={s}
        title="Unspecified diagnosis rate"
        sub="Share of invoices coded R69"
        points={shareTrend(
          s.h,
          s.f,
          (p) => p.r69,
          (p) => p.inv,
        )}
        className={HALF}
      />
      <StackCard
        s={s}
        title="Critical lab results over time"
        get={(p) => p.critical}
        unit="critical results"
        className={HALF}
      />
    </>
  );
}

function OrderVolumes(s: Shared) {
  const adm = total(s.facs, (x) => x.adm);
  const series: Series[] = [
    { key: "med", label: "Medications", color: "var(--nd-mark)" },
    { key: "lab", label: "Labs", color: "var(--nd-out)" },
    { key: "rad", label: "Imaging", color: "var(--nd-accent)" },
  ];
  const points = byMeasure(s.h, s.f, { med: (p) => p.med, lab: (p) => p.lab, rad: (p) => p.rad });
  return (
    <>
      <KpiGroup grid="grid-cols-2 min-[640px]:grid-cols-3 min-[1100px]:grid-cols-5">
        {volume(s, "Medication orders", "med")}
        {volume(s, "Lab orders", "lab")}
        {volume(s, "Imaging orders", "rad")}
        <KpiCard
          label="Medications per admission"
          value={adm ? oneDecimal(total(s.facs, (x) => x.med) / adm) : "n/a"}
          note={`over ${s.span}`}
        />
        <KpiCard
          label={`Critical results, ${s.span}`}
          value={int(total(s.facs, (x) => x.critical))}
          note={`of ${plural(
            total(s.facs, (x) => x.lab),
            "lab order",
          )}`}
        />
      </KpiGroup>
      <TrendCard
        title="Orders over time"
        points={points}
        series={series}
        format={int}
        unit="orders"
        className="col-span-12"
      />
    </>
  );
}

function Billing(s: Shared) {
  const billed = total(s.facs, (x) => x.billed);
  const inv = total(s.facs, (x) => x.inv);
  return (
    <>
      <KpiGroup grid="grid-cols-2 min-[640px]:grid-cols-3 min-[1100px]:grid-cols-5">
        {billedCard(s)}
        <KpiCard
          label={`Invoices, ${s.span}`}
          value={int(inv)}
          note={`${pct(
            total(s.facs, (x) => x.r69),
            inv,
          )} with an unspecified diagnosis`}
        />
        <KpiCard
          label="Average invoice"
          value={inv ? usd(billed / inv) : "n/a"}
          note={`over ${s.span}`}
        />
        {collectedCard(s)}
        <KpiCard
          label="Open receivables, last snapshot"
          value={usd(total(s.facs, (x) => x.ar_open))}
          note={`at ${stamp(s.h.to!)} UTC`}
        />
      </KpiGroup>
      <TrendCard
        title="Billed over time"
        points={byFacility(s.h, s.f, (p) => p.billed)}
        series={facilitySeries(s.f)}
        format={usd}
        tick={usdTick}
        cash
        unit="billed"
        className={WIDE}
      />
      <DimCard s={s} title="Billed by payer" dim="payer" metric="billed" cash />
      <TrendCard
        title="Billed and collected"
        sub="Collected goes by payment date"
        points={byMeasure(s.h, s.f, { billed: (p) => p.billed, collected: (p) => p.collected })}
        series={[
          { key: "billed", label: "Billed", color: "var(--nd-mark)" },
          { key: "collected", label: "Collected", color: "var(--nd-accent)" },
        ]}
        kind="group"
        format={usd}
        tick={usdTick}
        cash
        className={HALF}
      />
      <DimCard
        s={s}
        title="What was charged"
        dim="charge_category"
        metric="amount"
        label={chargeLabel}
        cash
        className="col-span-12 min-[640px]:col-span-6 min-[1100px]:col-span-3"
      />
      <DimCard
        s={s}
        title="Average invoice by department"
        dim="department"
        metric="billed"
        per="invoices"
        cash
        className="col-span-12 min-[640px]:col-span-6 min-[1100px]:col-span-3"
      />
    </>
  );
}

function Compared(s: Shared) {
  // The compare page is about all five; the facility filter only picks its focus on the live windows.
  const f: Filters = { ...s.f, fac: null };
  const occupancy = byFacility(s.h, f, (p) =>
    p.beds && p.census !== null ? (100 * p.census) / p.beds : null,
  );
  const late = byFacility(s.h, f, (p) => (p.census ? (100 * (p.overdue ?? 0)) / p.census : null));
  return (
    <>
      <TrendCard
        title="Occupancy by facility"
        sub="Patients in a bed against staffed beds"
        points={occupancy}
        series={facilitySeries(f)}
        kind="line"
        format={percent}
        className={HALF}
      />
      <TrendCard
        title="Past target discharge by facility"
        sub="Share of patients in a bed"
        points={late}
        series={facilitySeries(f)}
        kind="line"
        format={percent}
        className={HALF}
      />
    </>
  );
}

/* ---------- shared cards: functions, not components, so KpiGroup can read them ---------- */
const spark = (s: Shared, get: Parameters<typeof byFacility>[2]) =>
  byFacility(s.h, s.f, get).flatMap((p) => (p.total === null ? [] : [p.total]));

const volume = (
  s: Shared,
  name: string,
  k: Exclude<PriorMetric, "billed">,
  good?: "up" | "down",
) => (
  <KpiCard
    label={`${name}, ${s.span}`}
    value={int(total(s.facs, (x) => x[k]))}
    note={s.delta(k, good)}
    spark={spark(s, (p) => p[k])}
  />
);
const billedCard = (s: Shared) => (
  <KpiCard
    label={`Billed, ${s.span}`}
    value={usd(total(s.facs, (x) => x.billed))}
    note={s.delta("billed", "up")}
    spark={spark(s, (p) => p.billed)}
  />
);
const collectedCard = (s: Shared) => (
  <KpiCard
    label={`Collected, ${s.span}`}
    value={usd(total(s.facs, (x) => x.collected))}
    note="by payment date"
    spark={spark(s, (p) => p.collected)}
  />
);
const stay = (s: Shared) => {
  const dis = total(s.facs, (x) => x.dis);
  return (
    <KpiCard
      label={`Average length of stay, ${s.span}`}
      value={dis ? oneDecimal(total(s.facs, (x) => x.los_sum) / dis) : "n/a"}
      unit={dis ? "hours" : undefined}
      note={`over ${plural(dis, "discharge")}`}
    />
  );
};
const occupancy = (s: Shared) => {
  const census = total(s.facs, (x) => x.census);
  const beds = total(s.facs, (x) => x.beds);
  return (
    <KpiCard
      label={`Average occupancy, ${s.span}`}
      value={pct(census, beds)}
      note={`${oneDecimal(census)} of ${int(beds)} beds`}
      spark={spark(s, (p) => p.census)}
    />
  );
};

function trendTable(
  points: TrendPoint[],
  series: Series[],
  cell: (n: number) => Cell,
  withTotal: boolean,
  suffix = "",
): TableData {
  const show = (v: number | null | undefined): Cell =>
    v === null || v === undefined ? "no data" : cell(v);
  return {
    head: [
      "Period",
      ...series.map((x) => x.label + suffix),
      ...(withTotal ? [`Total${suffix}`] : []),
    ],
    rows: points.map((p) => [
      p.label,
      ...series.map((x) => show(p.values[x.key])),
      ...(withTotal ? [show(p.total)] : []),
    ]),
  };
}

function TrendCard({
  title,
  sub = "Times in UTC",
  points,
  series,
  kind = "stack",
  format,
  tick,
  unit,
  cash = false,
  decimals = 0,
  limit,
  max,
  className = WIDE,
}: {
  title: string;
  sub?: string;
  points: TrendPoint[];
  series: Series[];
  kind?: "stack" | "area" | "group" | "line";
  format: (n: number) => string;
  tick?: (n: number) => string;
  /** names the total; also adds the total column to the table */
  unit?: string;
  cash?: boolean;
  /** decimals kept in the table */
  decimals?: number;
  limit?: { at: number; label: string };
  max?: number;
  className?: string;
}) {
  const share = format === percent;
  const table = trendTable(
    points,
    series,
    cash ? money : (n) => round(n, share ? 1 : decimals),
    !!unit && series.length > 1,
    cash ? " (USD)" : share ? " (%)" : "",
  );
  const any = points.some((p) => series.some((x) => p.values[x.key]));
  return (
    <ChartCard title={title} sub={sub} className={className} table={any ? table : undefined}>
      {any ? (
        <div className="flex h-full flex-col">
          {series.length > 1 && <Legend items={series} />}
          <TrendChart
            points={points}
            series={series}
            kind={kind}
            format={format}
            tick={tick}
            unit={unit}
            limit={limit}
            max={max}
          />
        </div>
      ) : (
        <EmptyChart>Nothing was recorded in this period for this selection.</EmptyChart>
      )}
    </ChartCard>
  );
}

const StackCard = ({
  s,
  title,
  get,
  unit,
  className,
}: {
  s: Shared;
  title: string;
  get: Parameters<typeof byFacility>[2];
  unit: string;
  className?: string;
}) => (
  <TrendCard
    title={title}
    points={byFacility(s.h, s.f, get)}
    series={facilitySeries(s.f)}
    format={int}
    unit={unit}
    className={className}
  />
);

function CensusCard({ s, className }: { s: Shared; className?: string }) {
  const beds = Math.round(total(s.facs, (x) => x.beds));
  return (
    <TrendCard
      title="Census by facility"
      sub={`Patients in a bed${s.h.step > 1 ? `, average per ${s.h.step === 24 ? "day" : `${s.h.step} hours`}` : " at each hour"}. Times in UTC.`}
      points={byFacility(s.h, s.f, (p) => p.census)}
      series={facilitySeries(s.f)}
      kind="area"
      format={s.h.step > 1 ? oneDecimal : int}
      tick={int}
      decimals={s.h.step > 1 ? 1 : 0}
      unit="patients in a bed"
      limit={{ at: beds, label: `Beds ${beds}` }}
      className={className}
    />
  );
}

const InOutCard = ({ s }: { s: Shared }) => (
  <TrendCard
    title="Admissions and discharges"
    points={byMeasure(s.h, s.f, { adm: (p) => p.adm, dis: (p) => p.dis })}
    series={[
      { key: "adm", label: "Admissions", color: "var(--nd-mark)" },
      { key: "dis", label: "Discharges", color: "var(--nd-out)" },
    ]}
    kind="group"
    format={int}
  />
);

const ShareCard = ({
  title,
  sub,
  points,
  className,
}: {
  s: Shared;
  title: string;
  sub: string;
  points: TrendPoint[];
  className: string;
}) => (
  <TrendCard
    title={title}
    sub={sub}
    points={points}
    series={[{ key: "share", label: "Share", color: "var(--nd-mark)" }]}
    kind="line"
    format={percent}
    max={100}
    className={className}
  />
);

/** Ranked totals of one dimension, from the daily snapshots: they cover finished days, so the card says which. */
function DimCard({
  s,
  title,
  dim,
  metric,
  per,
  label = (k) => k,
  labelWidth,
  cash = false,
  className = SIDE,
}: {
  s: Shared;
  title: string;
  dim: "department" | "payer" | "alert_rule" | "charge_category";
  metric: string;
  /** divide by this metric; keys with fewer than 5 of it are left out */
  per?: string;
  label?: (k: string) => string;
  labelWidth?: number;
  cash?: boolean;
  className?: string;
}) {
  const d = s.dims?.data;
  const bars: Bar[] = !d
    ? []
    : per
      ? dimRatio(d, s.f, dim, metric, per)
      : dimBars(d, s.f, dim, metric);
  return (
    <ChartCard
      title={title}
      sub={d ? dimsPeriod(d) : "Finished UTC days"}
      className={className}
      table={{
        head: [
          title.replace(/^.* by /, "").replace(/^\w/, (c) => c.toUpperCase()),
          cash ? "Amount (USD)" : "Count",
        ],
        rows: bars.map((b) => [label(b.key), cash ? money(b.value) : b.value]),
      }}
    >
      <RankedBars
        items={bars}
        label={label}
        unit=""
        labelWidth={labelWidth}
        format={cash ? usd : int}
        valueWidth={cash ? 54 : 40}
        empty={
          !d
            ? s.dims?.failed
              ? "The daily snapshots could not be loaded. Retrying."
              : "Loading daily snapshots…"
            : d.days_covered === 0
              ? "No finished day is recorded yet. The daily snapshot is taken at 00:12 UTC."
              : "Nothing in this selection."
        }
      />
    </ChartCard>
  );
}

type Column = [head: string, get: (x: FacilityHistory) => Cell];
const COLUMNS = {
  adm: ["Admissions", (x) => x.adm],
  dis: ["Discharges", (x) => x.dis],
  stay: ["Average stay (hours)", (x) => (x.dis ? round(x.los_sum / x.dis) : "n/a")],
  occ: ["Average occupancy", (x) => pct(x.census, x.beds)],
  late: ["Average past target", (x) => pct(x.overdue, x.census)],
  recall: ["Returning patients", (x) => pct(x.recall, x.adm)],
  billed: ["Billed (USD)", (x) => money(x.billed)],
  collected: ["Collected (USD)", (x) => money(x.collected)],
  inv: ["Invoices", (x) => x.inv],
  avg: ["Average invoice (USD)", (x) => (x.inv ? money(x.billed / x.inv) : "n/a")],
  ar: ["Open at last snapshot (USD)", (x) => money(x.ar_open)],
  r69: ["Unspecified diagnosis", (x) => pct(x.r69, x.inv)],
  alerts: ["Safety alerts", (x) => x.alerts],
  critical: ["Critical results", (x) => x.critical],
  med: ["Medications", (x) => x.med],
  lab: ["Labs", (x) => x.lab],
  rad: ["Imaging", (x) => x.rad],
  per: ["Medications per admission", (x) => (x.adm ? round(x.med / x.adm) : "n/a")],
} satisfies Record<string, Column>;
const ON_PAGE: Record<DashboardPage, (keyof typeof COLUMNS)[]> = {
  exec: ["adm", "dis", "stay", "occ", "late", "billed", "r69"],
  flow: ["adm", "dis", "recall", "stay", "occ", "late"],
  quality: ["alerts", "critical", "lab", "r69", "inv"],
  orders: ["med", "lab", "rad", "per", "critical"],
  revenue: ["billed", "inv", "avg", "collected", "ar", "r69"],
  compare: ["adm", "dis", "stay", "occ", "late", "billed", "avg", "alerts", "med", "r69"],
  terms: [],
};

function FacilityTable({
  rows,
  page,
  active,
  span,
  onSelect,
}: {
  rows: FacilityHistory[];
  page: DashboardPage;
  active: Filters["fac"];
  span: string;
  onSelect: (key: FacilityHistory["key"]) => void;
}) {
  const cols = ON_PAGE[page].map((k) => COLUMNS[k] as Column);
  const table: TableData = {
    head: ["Facility", ...cols.map(([h]) => h)],
    rows: rows.map((x) => [x.name, ...cols.map(([, get]) => get(x))]),
  };
  const cell = "border-b border-nd-line px-2.5 py-[7px] text-right whitespace-nowrap";
  return (
    <ChartCard
      title="Facilities side by side"
      sub={`Totals and averages over ${span}. Select a facility to filter the page.`}
      className="col-span-12"
      table={table}
    >
      <div
        className="overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label="Facilities side by side, scrollable"
      >
        <table className="w-full text-[12.5px] tabular-nums">
          <thead>
            <tr>
              {table.head.map((h, i) => (
                <th
                  key={h}
                  scope="col"
                  className={`whitespace-nowrap border-b border-nd-line-2 px-2.5 py-1.5 text-xs font-medium text-nd-ink-2 ${i ? "text-right" : "pl-0 text-left"}`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr
                key={x.key}
                className={`hover:bg-nd-hover [&:last-child>*]:border-0 ${active && !active.includes(x.key) ? "opacity-30" : ""}`}
              >
                <th
                  scope="row"
                  className="border-b border-nd-line py-[7px] pr-2.5 text-left font-medium"
                >
                  <button
                    type="button"
                    aria-pressed={!!active?.includes(x.key)}
                    aria-label={`${x.name}. Filter the page`}
                    onClick={() => onSelect(x.key)}
                    className="inline-flex items-center gap-2 whitespace-nowrap rounded"
                  >
                    <i
                      aria-hidden
                      className="h-[9px] w-[9px] flex-none rounded-[2.5px]"
                      style={{ background: FACILITIES.find((y) => y.key === x.key)!.color }}
                    />
                    {x.name}
                  </button>
                </th>
                {cols.map(([h, get]) => {
                  const c = get(x);
                  return (
                    <td key={h} className={cell}>
                      {typeof c === "object"
                        ? c.text
                        : typeof c === "number"
                          ? c.toLocaleString("en-US")
                          : c}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartCard>
  );
}
