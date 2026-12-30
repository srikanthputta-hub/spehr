import { useEffect, useMemo, useState } from "react";
import { useChart } from "@/components/chart/chart-context";
import { criticalText } from "@/components/chart/styles";
import {
  buildAnalytes,
  groupByPanel,
  isCriticalFlag,
  isMicrobiology,
} from "@/components/chart/logic/results";
import { MicrobiologyList } from "@/components/chart/OtherClinical";
import { RadiologyView } from "@/components/chart/RadiologyView";
import { ResultsReview } from "@/components/chart/ResultsReview";
import { VitalsFlowsheet } from "@/components/chart/VitalsFlowsheet";
import { cn } from "@/lib/utils";

/** The sections that the address bar and other pages can name. Everything else in the list is a laboratory panel. */
const SECTIONS = ["laboratory", "imaging", "microbiology", "vitals"];

interface Group {
  id: string;
  label: string;
  /** Null while it is not known. */
  count?: number | null;
  critical?: boolean;
  panel?: boolean;
}

/** Everything measured or reported: groups to choose from on the left, the chosen one on the right. */
export function ResultsTab({ section, visit }: { section: string | null; visit: number }) {
  const { results, imaging, labs, patient } = useChart();
  const [group, setGroup] = useState(section ?? "laboratory");
  useEffect(() => setGroup(section ?? "laboratory"), [section, visit]);

  const panels = useMemo(
    () => groupByPanel(buildAnalytes(results ?? [], patient.gender)),
    [results, patient.gender],
  );
  const critical = (p: (typeof panels)[number]) =>
    p.analytes.some((a) => isCriticalFlag(a.latest.flag));
  const groups: Group[] = [
    {
      id: "laboratory",
      label: "All laboratory",
      count: results && panels.reduce((n, p) => n + p.analytes.length, 0),
      critical: panels.some(critical),
    },
    ...panels.map((p) => ({
      id: p.panel,
      label: p.panel,
      count: p.analytes.length,
      critical: critical(p),
      panel: true,
    })),
    { id: "vitals", label: "Vital signs" },
    { id: "imaging", label: "Imaging", count: imaging.rows && imaging.rows.length },
    {
      id: "microbiology",
      label: "Microbiology",
      count: labs.rows && labs.rows.filter(isMicrobiology).length,
    },
  ];
  // A panel whose last result was withdrawn is gone from the list; the whole laboratory takes its place.
  const open =
    groups.some((g) => g.id === group) || SECTIONS.includes(group) ? group : "laboratory";

  return (
    <div className="lg:grid lg:min-h-[calc(100vh-14rem)] lg:grid-cols-[190px_minmax(0,1fr)] print:block print:min-h-0">
      <nav
        aria-label="Result groups"
        className="border-line bg-surface max-lg:flex max-lg:flex-wrap max-lg:border-b lg:border-r print:hidden"
      >
        {groups.map((g) => (
          <button
            key={g.id}
            type="button"
            aria-current={g.id === open || undefined}
            onClick={() => setGroup(g.id)}
            className={cn(
              "flex min-h-7 cursor-pointer items-center justify-between gap-2 px-2 text-left text-sm outline-offset-[-2px] max-lg:min-h-9 lg:w-full lg:border-l-4",
              g.panel && "lg:pl-5",
              g.id === open
                ? "border-l-teal bg-teal-soft font-semibold text-ink max-lg:shadow-[inset_0_-2px_0_var(--teal)]"
                : "border-l-transparent text-ink-2 hover:bg-surface-3 hover:text-ink",
            )}
          >
            <span>
              {g.label}
              {g.critical && <span className={cn("ml-1.5 text-xs", criticalText)}>critical</span>}
            </span>
            {g.count !== undefined && (
              <span className="text-xs font-normal tabular-nums text-ink-3">{g.count ?? "…"}</span>
            )}
          </button>
        ))}
      </nav>
      <div className="min-w-0">
        {open === "vitals" ? (
          <VitalsFlowsheet />
        ) : open === "imaging" ? (
          <RadiologyView />
        ) : open === "microbiology" ? (
          <MicrobiologyList />
        ) : (
          <ResultsReview key={open} panel={open === "laboratory" ? undefined : open} />
        )}
      </div>
    </div>
  );
}
