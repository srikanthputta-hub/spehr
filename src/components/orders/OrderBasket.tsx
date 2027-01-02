import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Loader2, PenLine } from "lucide-react";
import { toast } from "sonner";
import { InlineError } from "@/components/common/InlineError";
import { StatusBadge } from "@/components/common/StatusBadge";
import { useActiveStaff } from "@/lib/facility-context";
import { formatDateTime } from "@/lib/format";
import {
  itemName,
  lineProblems,
  PRIORITIES,
  type BasketLine,
  type Priority,
  type SignOptions,
  type SignResult,
} from "@/lib/order-basket";
import { isActive, type OrderChart } from "@/lib/order-chart";
import type { OrderPatient } from "@/lib/order-placement";
import type { SearchHit } from "@/lib/order-search";
import { cn } from "@/lib/utils";
import {
  addLines,
  clearResults,
  openProblems,
  recheck,
  refreshChart,
  removeLines,
  setOverride,
  signBasket,
  updateItem,
  useBasket,
  warningsOf,
  type AddLine,
  type Added,
} from "./basket-store";
import { ActiveOrders } from "./ActiveOrders";
import { BasketLineCard, OrderDataLists, ReviewLine } from "./BasketLineCard";
import { btnCls, primaryCls } from "./fields";
import { OrderSearch } from "./OrderSearch";
import { useFavorites } from "./useFavorites";

/** Put orders in a patient's basket; an imaging order starts with the patient's own reason. */
export function addToBasket(patient: OrderPatient, lines: AddLine[]): Promise<Added> {
  const reason = patient.indication ?? "";
  return addLines(
    patient.mrn,
    lines.map((l) =>
      l.item.kind === "imaging" && !l.item.indication
        ? { ...l, item: { ...l.item, indication: reason } }
        : l,
    ),
  );
}

/** Say what was left out and why. Nothing to say when everything went in. */
export function tellAdded(a: Added, tasks: string[] = []) {
  const left = [
    a.inBasket.length && `Already in the basket: ${a.inBasket.join(", ")}.`,
    a.onOrder.length && `Already on order for this patient: ${a.onOrder.join(", ")}.`,
    tasks.length && `Care tasks, not orders: ${tasks.join(", ")}.`,
  ].filter(Boolean);
  if (left.length)
    toast.info(a.added.length ? `${a.added.length} added to the basket` : "Nothing new to add", {
      description: left.join(" "),
    });
}

const OUTCOME = {
  placed: { tone: "success", label: "Ordered" },
  held: { tone: "warning", label: "Held" },
  rejected: { tone: "critical", label: "Rejected" },
  failed: { tone: "critical", label: "Not ordered" },
} as const;

/**
 * Order entry for one patient: search and add, review, sign everything at once. Unsigned orders stay in the basket
 * when this is closed. Ctrl+Enter goes to the review, and signs from there.
 */
export function OrderBasket({
  patient,
  medStatus = "Ordered",
  inDialog = false,
  onSigned,
}: {
  patient: OrderPatient;
  /** Where a medication starts: see SignOptions. */
  medStatus?: SignOptions["medStatus"];
  inDialog?: boolean;
  onSigned?: (results: SignResult[]) => void;
}) {
  const mrn = patient.mrn;
  const md = useActiveStaff("MD");
  const basket = useBasket(mrn);
  const { lines, chart, chartError, signing, results } = basket;
  const [view, setView] = useState<"new" | "active">("new");
  const [reviewing, setReviewing] = useState(false);
  const favorites = useFavorites(md.name, signing);
  const searchRef = useRef<HTMLInputElement>(null);
  const wasReviewing = useRef(false);
  const tabsId = useId();
  const reviewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refreshChart(mrn);
  }, [mrn]);
  useEffect(() => {
    if (lines.length === 0) setReviewing(false);
  }, [lines.length]);
  useEffect(() => {
    // The focused button goes away with the step: keep the keyboard inside the basket.
    if (reviewing) reviewRef.current?.focus();
    else if (wasReviewing.current) searchRef.current?.focus();
    wasReviewing.current = reviewing;
  }, [reviewing]);

  const problems = openProblems(basket);
  const active = (chart?.orders ?? []).filter(isActive).length;

  const add = async (hit: SearchHit) => {
    const many = hit.type === "Panel" || hit.type === "Order set";
    tellAdded(
      await addToBasket(
        patient,
        hit.lines.map((l) => ({ ...l, ...(many ? { group: hit.label } : {}) })),
      ),
      hit.tasks,
    );
  };

  const review = () => {
    if (lines.length === 0 || signing) return;
    setReviewing(true);
    void recheck(mrn);
  };

  const sign = async () => {
    if (signing || problems.length > 0) return;
    try {
      const signed = await signBasket(patient, { clinician: md.name, medStatus });
      if (signed.length === 0) return;
      setReviewing(false);
      const n = (o: SignResult["outcome"]) => signed.filter((r) => r.outcome === o).length;
      const bad = signed.length - n("placed");
      (bad ? toast.warning : toast.success)(
        [
          `${n("placed")} ordered`,
          n("held") && `${n("held")} held`,
          n("rejected") && `${n("rejected")} rejected`,
          n("failed") && `${n("failed")} not ordered`,
        ]
          .filter(Boolean)
          .join(", "),
      );
      onSigned?.(signed);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The orders could not be signed");
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || view !== "new") return;
    e.preventDefault();
    // Holding the keys must not carry on from the review into the signature.
    if (e.repeat) return;
    if (reviewing) void sign();
    else review();
  };

  const lineProps = (line: BasketLine) => ({
    line,
    warnings: warningsOf(basket, line),
    disabled: signing,
    onReason: (v: string) => setOverride(mrn, line.id, v),
  });

  const groups = [...new Set(lines.map((l) => l.group ?? ""))].map((g) => ({
    name: g,
    lines: lines.filter((l) => (l.group ?? "") === g),
  }));

  return (
    <div onKeyDown={onKeyDown} data-testid="order-basket" className="min-w-0 space-y-3">
      <OrderDataLists />
      {!reviewing && (
        <div
          role="tablist"
          aria-label="Orders"
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const next = view === "new" ? "active" : "new";
            setView(next);
            document.getElementById(`${tabsId}-${next}`)?.focus();
          }}
          className="flex gap-4 border-b border-slate-200"
        >
          {(
            [
              ["new", `New orders${lines.length ? ` (${lines.length})` : ""}`],
              ["active", `Active orders${chart ? ` (${active})` : ""}`],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              id={`${tabsId}-${v}`}
              tabIndex={view === v ? 0 : -1}
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn(
                "-mb-px border-b-2 px-1 pb-1.5 text-[max(0.8125rem,11px)] font-semibold transition-colors",
                view === v
                  ? "border-navy-ink text-slate-900"
                  : "border-transparent text-slate-600 hover:text-slate-900",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {chartError && (
        <InlineError
          message={`${chartError} Duplicate orders cannot be checked until the chart is read.`}
          onRetry={() => void refreshChart(mrn)}
        />
      )}

      {view === "active" && !reviewing ? (
        <ActiveOrders patient={patient} clinician={md.name} />
      ) : reviewing ? (
        <div
          ref={reviewRef}
          tabIndex={-1}
          role="region"
          aria-label={`Review ${lines.length} orders for ${patient.name}`}
          className="space-y-3 focus:outline-none"
        >
          <h3 className="text-sm font-semibold text-slate-900">
            Review {lines.length} order{lines.length === 1 ? "" : "s"} for {patient.name}
          </h3>
          <PatientFacts chart={chart} />
          <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200">
            {lines.map((l) => (
              <ReviewLine key={l.id} {...lineProps(l)} />
            ))}
          </ul>
        </div>
      ) : (
        <>
          <Results results={results} signing={signing} onClear={() => clearResults(mrn)} />
          <OrderSearch inputRef={searchRef} favorites={favorites} onAdd={(h) => void add(h)} />
          {lines.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-300 px-3 py-6 text-center text-[max(0.8125rem,11px)] text-slate-600">
              The basket is empty. Search above to add orders.
            </p>
          ) : (
            groups.map((g) => (
              <section key={g.name} className="overflow-hidden rounded-lg border border-slate-200">
                {g.name && (
                  <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5">
                    <h3 className="min-w-0 truncate text-[max(0.75rem,11px)] font-semibold text-slate-800">
                      {g.name}
                    </h3>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {g.lines.some((l) => l.item.kind !== "med") && (
                        <select
                          aria-label={`Priority of all of ${g.name}`}
                          value=""
                          disabled={signing}
                          onChange={(e) => {
                            const priority = e.target.value as Priority;
                            for (const l of g.lines)
                              if (l.item.kind !== "med") updateItem(mrn, l.id, { priority });
                          }}
                          className={cn(btnCls, "h-7")}
                        >
                          <option value="">Set priority of all</option>
                          {PRIORITIES.map((p) => (
                            <option key={p}>{p}</option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        disabled={signing}
                        onClick={() => {
                          removeLines(
                            mrn,
                            g.lines.map((l) => l.id),
                          );
                          searchRef.current?.focus();
                        }}
                        className={cn(btnCls, "h-7")}
                      >
                        Remove all {g.lines.length}
                      </button>
                    </span>
                  </header>
                )}
                <ul className="divide-y divide-slate-200">
                  {g.lines.map((l) => (
                    <BasketLineCard
                      key={l.id}
                      {...lineProps(l)}
                      favorites={favorites}
                      onChange={(patch) => updateItem(mrn, l.id, patch)}
                      onRemove={() => {
                        removeLines(mrn, [l.id]);
                        searchRef.current?.focus();
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}

      {view === "new" && lines.length > 0 && (
        <div
          className={cn(
            "z-10 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white py-3",
            inDialog && "sticky -bottom-4 -mb-4 sm:-bottom-6 sm:-mb-6",
          )}
        >
          <div
            className="min-w-0 flex-1 basis-48 text-[max(0.75rem,11px)] max-sm:basis-full text-slate-700"
            aria-live="polite"
          >
            {signing
              ? `Signing: ${results.length} of ${lines.length}`
              : reviewing && problems.length > 0
                ? `${itemName(problems[0].item)}: ${lineProblems(problems[0], warningsOf(basket, problems[0]))[0]}`
                : problems.length > 0
                  ? `${problems.length} of ${lines.length} not ready to sign`
                  : reviewing
                    ? `Signing as ${md.name}`
                    : `${lines.length} ready to sign`}
          </div>
          {reviewing && (
            <button
              type="button"
              disabled={signing}
              onClick={() => setReviewing(false)}
              className={cn(btnCls, "h-9 px-3.5")}
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Back to edit
            </button>
          )}
          <button
            type="button"
            disabled={signing || (reviewing && problems.length > 0)}
            onClick={reviewing ? () => void sign() : review}
            className={cn(primaryCls, "h-9 px-3.5 max-sm:flex-1")}
          >
            {signing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              reviewing && <PenLine className="h-3.5 w-3.5" />
            )}
            {reviewing ? `Sign all (${lines.length})` : `Review and sign (${lines.length})`}
            <kbd className="font-sans text-[11px] font-normal opacity-80 max-sm:hidden">
              Ctrl+Enter
            </kbd>
          </button>
        </div>
      )}
    </div>
  );
}

/** What must be in view when signing: allergies, kidney function, weight and the alerts still open. */
function PatientFacts({ chart }: { chart: OrderChart | null }) {
  const renal = chart?.renal;
  const facts = [
    ["Allergies", chart?.allergies ?? "Not read", !!chart?.hasAllergies],
    [
      "Kidney function",
      renal
        ? `Creatinine ${renal.creatinine} mg/dL${renal.egfr != null ? `, eGFR ${renal.egfr}` : ""} (${formatDateTime(renal.at)})`
        : chart
          ? "No creatinine result on the chart"
          : "Not read",
      renal?.egfr != null && renal.egfr < 60,
    ],
    // The chart has no field for it: doses per kg need it measured.
    ["Weight", "No measured weight stored for this patient", false],
  ] as const;
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-3">
        {facts.map(([label, value, alert]) => (
          <div key={label}>
            <dt className="text-[11px] font-medium text-slate-600">{label}</dt>
            <dd
              className={cn(
                "text-[max(0.8125rem,11px)]",
                alert ? "font-bold text-red-800" : "text-slate-900",
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-2 border-t border-slate-200 pt-1.5 text-[max(0.75rem,11px)]">
        <span className="font-medium text-slate-600">Active safety alerts: </span>
        {!chart ? (
          "Not read"
        ) : chart.alerts.length === 0 ? (
          "None"
        ) : (
          <ul className="mt-0.5 list-disc pl-4 text-red-900">
            {chart.alerts.map((a) => (
              <li key={a.id}>{a.text}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Results({
  results,
  signing,
  onClear,
}: {
  results: SignResult[];
  signing: boolean;
  onClear: () => void;
}) {
  if (results.length === 0 || signing) return null;
  return (
    <section
      aria-label="Result of signing"
      className="overflow-hidden rounded-lg border border-slate-200"
    >
      <header className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5">
        <h3 className="text-[max(0.75rem,11px)] font-semibold text-slate-800">Signed just now</h3>
        <button type="button" onClick={onClear} className={cn(btnCls, "h-7")}>
          Clear
        </button>
      </header>
      <ul className="divide-y divide-slate-200">
        {results.map((r) => (
          <li
            key={r.lineId}
            data-testid="sign-result"
            className="flex items-start gap-2 px-3 py-1.5 text-[max(0.8125rem,11px)]"
          >
            <StatusBadge
              status={OUTCOME[r.outcome].tone}
              label={OUTCOME[r.outcome].label}
              className="mt-0.5 w-[88px] shrink-0 justify-center"
            />
            <span className="min-w-0">
              <b>{r.name}</b> <span className="text-slate-700">{r.detail}</span>
              {r.message && (
                <span className="block text-[max(0.75rem,11px)] text-slate-800">{r.message}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
