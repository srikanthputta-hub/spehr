import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/common/InlineError";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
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
import type { OrderChart } from "@/lib/order-chart";
import type { OrderPatient } from "@/lib/order-placement";
import type { SearchHit } from "@/lib/order-search";
import { cn } from "@/lib/utils";
import { listNameOf } from "@/lib/patient-name";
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
  const [reviewing, setReviewing] = useState(false);
  const favorites = useFavorites(md.name, signing);
  const searchRef = useRef<HTMLInputElement>(null);
  const wasReviewing = useRef(false);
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
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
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

  const problemText = signing
    ? `Signing: ${results.length} of ${lines.length}`
    : problems.length === 0
      ? reviewing
        ? `Signing as ${md.name}`
        : `${lines.length} ready to sign`
      : reviewing
        ? `${itemName(problems[0].item)}: ${lineProblems(problems[0], warningsOf(basket, problems[0]))[0]}`
        : `${problems.length} of ${lines.length} not ready to sign`;
  const signBar = lines.length > 0 && (
    <footer
      className={cn(
        "sticky z-10 flex flex-wrap items-center gap-2 border-t border-line-strong bg-surface-3 px-2 py-1.5",
        inDialog ? "-bottom-4 sm:-bottom-6" : "bottom-0",
      )}
    >
      <div className="min-w-0 flex-1 basis-40 text-xs text-ink-2" aria-live="polite">
        {problemText}
      </div>
      {reviewing && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={signing}
          onClick={() => setReviewing(false)}
        >
          Back to edit
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        title="Ctrl+Enter"
        disabled={signing || (reviewing && problems.length > 0)}
        onClick={reviewing ? () => void sign() : review}
      >
        {reviewing ? `Sign all (${lines.length})` : `Review and sign (${lines.length})`}
      </Button>
    </footer>
  );

  return (
    <div
      onKeyDown={onKeyDown}
      data-testid="order-basket"
      className="@container min-w-0 space-y-2 text-sm text-ink"
    >
      <OrderDataLists />
      {chartError && (
        <InlineError
          message={`${chartError} Duplicate orders cannot be checked until it is.`}
          onRetry={() => void refreshChart(mrn)}
        />
      )}

      {reviewing ? (
        <div
          ref={reviewRef}
          tabIndex={-1}
          role="region"
          aria-label={`Review ${lines.length} orders for ${listNameOf(patient.name)}`}
          className="border border-line-strong focus:outline-none"
        >
          <h3 className="border-b border-line bg-surface-3 px-2 py-1 font-semibold">
            Review {lines.length} order{lines.length === 1 ? "" : "s"} for{" "}
            {listNameOf(patient.name)}
          </h3>
          <PatientFacts chart={chart} />
          <ul className="divide-y divide-line">
            {lines.map((l) => (
              <ReviewLine key={l.id} {...lineProps(l)} />
            ))}
          </ul>
          {signBar}
        </div>
      ) : (
        // In a wide window the unsigned orders wait on the right; in a narrow pane they follow the search.
        <div className="grid items-start gap-2 @3xl:grid-cols-[minmax(0,1fr)_400px] @3xl:grid-rows-[auto_1fr] @3xl:gap-3">
          <OrderSearch inputRef={searchRef} favorites={favorites} onAdd={(h) => void add(h)} />
          <div className="min-w-0 space-y-2 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1">
            <Results results={results} signing={signing} onClear={() => clearResults(mrn)} />
            <section aria-label="Unsigned orders" className="@container border border-line-strong">
              <h3 className="border-b border-line bg-surface-3 px-2 py-1 font-semibold">
                Unsigned orders ({lines.length})
              </h3>
              {lines.length === 0 && (
                <p className="px-2 py-1.5 text-ink-2">
                  None. What you add waits here until you sign it.
                </p>
              )}
              {groups.map((g) => (
                <div key={g.name} className="border-b border-line last:border-0">
                  {g.name && (
                    <header className="flex flex-wrap items-center gap-x-2 border-b border-line bg-surface-2 px-2">
                      <h4 className="min-w-0 flex-1 basis-40 py-0.5 text-xs font-semibold text-ink-2">
                        {g.name}
                      </h4>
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
                          className="h-6 rounded-md border border-input bg-surface px-1 text-xs"
                        >
                          <option value="">Priority of all</option>
                          {PRIORITIES.map((p) => (
                            <option key={p}>{p}</option>
                          ))}
                        </select>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={signing}
                        onClick={() => {
                          removeLines(
                            mrn,
                            g.lines.map((l) => l.id),
                          );
                          searchRef.current?.focus();
                        }}
                      >
                        Remove all {g.lines.length}
                      </Button>
                    </header>
                  )}
                  <ul className="divide-y divide-line">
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
                </div>
              ))}
              {signBar}
            </section>
          </div>
          <ActiveOrders patient={patient} clinician={md.name} />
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
    <div className="border-b border-line bg-surface-2 px-3 py-1.5">
      <dl className="grid gap-x-6 gap-y-1 @lg:grid-cols-3">
        {facts.map(([label, value, alert]) => (
          <div key={label}>
            <dt className="text-xs text-ink-3">{label}</dt>
            <dd className={cn(alert && "font-semibold text-critical")}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-1">
        <span className="text-xs text-ink-3">Active safety alerts: </span>
        {!chart ? (
          "Not read"
        ) : chart.alerts.length === 0 ? (
          "None"
        ) : (
          <ul className="mt-0.5 list-disc pl-4 font-semibold text-critical">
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
    <section aria-label="Result of signing" className="border border-line">
      <header className="flex items-center justify-between border-b border-line bg-surface-3 px-2">
        <h3 className="font-semibold">Signed just now</h3>
        <Button type="button" size="sm" variant="ghost" onClick={onClear}>
          Clear
        </Button>
      </header>
      <ul className="divide-y divide-line">
        {results.map((r) => (
          <li key={r.lineId} data-testid="sign-result" className="flex items-start gap-2 px-2 py-1">
            <StatusBadge
              status={OUTCOME[r.outcome].tone}
              label={OUTCOME[r.outcome].label}
              className="mt-0.5 w-[88px] shrink-0 justify-center"
            />
            <span className="min-w-0">
              <strong className="font-semibold">{r.name}</strong> {r.detail}
              {r.message && <span className="block text-xs text-ink-2">{r.message}</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
