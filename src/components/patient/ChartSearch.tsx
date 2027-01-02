import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  chartEntries,
  excerpt,
  searchChart,
  type ChartEntry,
  type ChartRows,
  type ChartSearchTab,
} from "@/lib/chart-search";
import { formatDate } from "@/lib/format";

/** Rows older than this are read again on the next search. */
const FRESH_MS = 60_000;
const RELEASED_LAB = new Set(["reported", "resulted", "completed"]);

/** Reads what the chart's own tabs show: released results, administered medicines, signed notes and imaging. */
async function loadRows(mrn: string, patient: ChartRows["patient"]): Promise<ChartEntry[]> {
  const [labs, meds, notes, imaging] = await Promise.all([
    supabase
      .from("lab_orders")
      .select("id, test_type, status, result_value, created_at, resulted_at")
      .eq("patient_mrn", mrn),
    supabase
      .from("medication_orders")
      .select(
        "id, medication_name, drug_name, medication, dose, route, status, administered_at, created_at",
      )
      .or(`patient_mrn.eq.${mrn},mrn.eq.${mrn}`),
    supabase
      .from("provider_notes")
      .select("id, author_name, note_type, content, signed_at")
      .eq("patient_mrn", mrn),
    // radiology_orders is not in the generated types
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("radiology_orders") as any)
      .select("id, exam_type, status, report_text, impression, ordered_at, resulted_at")
      .eq("patient_mrn", mrn),
  ]);
  const failed = labs.error ?? meds.error ?? notes.error ?? imaging.error;
  if (failed) throw new Error(failed.message);
  return chartEntries({
    patient,
    labs: (labs.data ?? [])
      .filter((l) => RELEASED_LAB.has((l.status ?? "").toLowerCase()) && !!l.result_value)
      .map((l) => ({ ...l, created_at: l.resulted_at ?? l.created_at })),
    meds: (meds.data ?? []).filter((m) => (m.status ?? "").toLowerCase() === "administered"),
    notes: notes.data ?? [],
    imaging: (imaging.data ?? []) as ChartRows["imaging"],
  });
}

/** Search box over the whole chart, with a list of what was found; choosing one opens its section. */
export function ChartSearch({
  mrn,
  patient,
  onOpen,
}: {
  mrn: string;
  patient: ChartRows["patient"];
  onOpen: (tab: ChartSearchTab) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChartEntry[] | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const loadedAt = useRef(0);
  const box = useRef<HTMLDivElement>(null);

  const load = async () => {
    if (state === "loading" || Date.now() - loadedAt.current < FRESH_MS) return;
    setState("loading");
    try {
      setEntries(await loadRows(mrn, patient));
      loadedAt.current = Date.now();
      setState("idle");
    } catch {
      setState("error");
    }
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const hits = useMemo(() => searchChart(entries ?? [], query), [entries, query]);
  const show = open && query.trim() !== "";
  const buttons = () =>
    Array.from(box.current?.querySelectorAll<HTMLButtonElement>("[data-hit]") ?? []);

  return (
    <div
      ref={box}
      className="relative w-full md:max-w-md print:hidden"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const list = buttons();
        if (!show || list.length === 0) return;
        e.preventDefault();
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length].focus();
      }}
    >
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setOpen(true);
          void load();
        }}
      >
        <label className="flex h-9 items-center gap-2 rounded-md border border-input bg-card px-2.5 text-foreground has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-1 has-[input:focus-visible]:outline-ring">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="sr-only">Search this chart</span>
          <input
            type="search"
            value={query}
            onFocus={() => {
              setOpen(true);
              void load();
            }}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            placeholder="Search chart: results, notes, meds, problems"
            className="min-w-0 flex-1 bg-transparent text-[max(0.8125rem,11px)] outline-none! placeholder:text-muted-foreground"
          />
        </label>
      </form>
      {show && (
        <div
          data-testid="chart-search-results"
          className="absolute left-0 right-0 top-full z-20 mt-1 max-h-[60vh] overflow-y-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg"
        >
          {state === "error" ? (
            <div className="flex items-center justify-between gap-2 px-3 py-3 text-[max(0.8125rem,11px)] text-foreground">
              Could not search the chart.
              <button
                type="button"
                onClick={() => void load()}
                className="h-8 rounded-md border border-border bg-card px-3 text-[max(0.75rem,11px)] font-semibold hover:bg-muted"
              >
                Retry
              </button>
            </div>
          ) : entries === null ? (
            <div className="px-3 py-3 text-[max(0.8125rem,11px)] text-muted-foreground">
              <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" /> Searching…
            </div>
          ) : (
            <>
              <div
                role="status"
                className="border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground"
              >
                {hits.length === 0
                  ? `No matches for “${query.trim()}” in this chart`
                  : `${hits.length} ${hits.length === 1 ? "match" : "matches"}`}
              </div>
              <ul className="divide-y divide-border">
                {hits.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      data-hit=""
                      onClick={() => {
                        setOpen(false);
                        onOpen(h.tab);
                      }}
                      className="block w-full px-3 py-2 text-left hover:bg-muted focus:bg-muted"
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate text-[max(0.8125rem,11px)] font-semibold text-foreground">
                          {h.title}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {h.section}
                          {h.at ? ` · ${formatDate(h.at)}` : ""}
                        </span>
                      </span>
                      <span className="block truncate text-[max(0.75rem,11px)] text-muted-foreground">
                        {excerpt(h.detail, query)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
