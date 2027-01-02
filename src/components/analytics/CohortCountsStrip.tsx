import { AlertTriangle, ChevronDown, Users } from "lucide-react";
import { Link } from "@tanstack/react-router";
import {
  cohortIsUrgent,
  useCohort,
  useCohortTiles,
  type CohortTile,
  type HighAcuityPatient,
} from "@/hooks/useCohortCounts";
import { InlineError } from "@/components/common/InlineError";
import { LoadingValue } from "@/components/common/LoadingSkeleton";
import { InfoHint } from "@/components/ui/info-hint";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { readFailed } from "@/lib/read-error";

type Variant = "pill" | "card";

interface Props {
  className?: string;
  facilityName?: string;
  variant?: Variant;
}

function patientLabel(p: HighAcuityPatient): string {
  const full = [p.first_name, p.last_name].filter(Boolean).join(" ").trim();
  return full || p.name || p.mrn;
}

function scopeSuffix(facilityName?: string) {
  return facilityName
    ? ` Scoped to admitted patients at ${facilityName}.`
    : " Scoped to admitted patients across the entire SPEHR network.";
}

function PatientList({
  patients,
  loading,
  facilityName,
  noun,
}: {
  patients: HighAcuityPatient[] | null;
  loading: boolean;
  facilityName?: string;
  /** Lower-case tile label, e.g. "high-acuity". */
  noun: string;
}) {
  if (loading && patients === null) {
    return <div className="text-xs text-slate-500 px-2 py-3">Loading…</div>;
  }
  // No Retry here: every tile shares one read, which is tried again each minute.
  if (patients === null)
    return (
      <InlineError
        message={`${readFailed(`The ${noun} patients`, null)} SPEHR tries again every minute.`}
      />
    );
  if (patients.length === 0) {
    return (
      <div className="text-xs text-slate-500 px-2 py-3">
        No {noun} admissions{facilityName ? ` at ${facilityName}` : ""}.
      </div>
    );
  }
  return (
    <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100">
      {patients.map((p) => (
        <li key={p.mrn}>
          <Link
            to="/patient/$mrn"
            params={{ mrn: p.mrn }}
            className="flex items-center justify-between gap-3 px-2.5 py-2 text-xs hover:bg-slate-100 rounded-sm"
          >
            <span className="flex flex-col leading-tight min-w-0">
              <span className="font-medium text-slate-900 truncate">{patientLabel(p)}</span>
              <span className="text-[10px] uppercase tracking-wider text-slate-500 tabular-nums">
                MRN {p.mrn}
                {p.room ? ` · Room ${p.room}` : ""}
              </span>
            </span>
            <span className="text-[10px] text-slate-700 font-semibold shrink-0">Open chart →</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * Compact clickable tiles — one per cohort tile in value_set_uses (use_type
 * "cohort_tile"; the built-in one is High-Acuity ED Presentations). Each shows
 * currently-admitted patients whose active conditions match its published
 * value set. Click to open a popover listing the actual patients (each
 * linkable to their chart at /patient/$mrn).
 *
 * Pass `facilityName` to scope to a single facility; omit for the true
 * network-wide total (only appropriate on the Network Analytics page).
 */
export default function CohortCountsStrip({
  className = "",
  facilityName,
  variant = "pill",
}: Props) {
  const tiles = useCohortTiles();
  if (variant === "card") {
    return (
      <>
        {tiles.map((t) => (
          <CohortTileView
            key={t.key}
            tile={t}
            className={className}
            facilityName={facilityName}
            variant={variant}
          />
        ))}
      </>
    );
  }
  return (
    <section
      className={`flex${tiles.length > 1 ? " flex-wrap gap-2" : ""} ${className}`}
      aria-label={
        tiles.length === 1
          ? `Currently admitted ${tiles[0].label.toLowerCase()} patients`
          : "Currently admitted patient cohorts"
      }
    >
      {tiles.map((t) => (
        <CohortTileView key={t.key} tile={t} facilityName={facilityName} variant={variant} />
      ))}
    </section>
  );
}

function CohortTileView({
  tile,
  className = "",
  facilityName,
  variant,
}: {
  tile: CohortTile;
  className?: string;
  facilityName?: string;
  variant: Variant;
}) {
  const { count, patients, loading } = useCohort(tile.valueSetName, facilityName);
  const noun = tile.label.toLowerCase();
  const urgent = cohortIsUrgent(tile.key, count);
  const failed = !loading && count === null;
  const display =
    loading && count === null ? (
      "…"
    ) : (
      <LoadingValue loading={false} failed={failed}>
        {count}
      </LoadingValue>
    );
  const examples = tile.description ? ` (${tile.description})` : "";
  const hintText = `Currently admitted patients (patients.status = "Admitted") who have at least one active condition or admission code in the published "${tile.valueSetName}" value set${examples}.${scopeSuffix(facilityName)} Click the tile to see the matched patients.`;
  const list = (
    <PatientList patients={patients} loading={loading} facilityName={facilityName} noun={noun} />
  );

  if (variant === "card") {
    return (
      <Popover>
        <div className={`relative ${className}`}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`Currently admitted ${noun} patients — open list`}
              // The same frame, sizes and order as KpiTile, so it stands as tall as the tiles beside it.
              className={`flex h-full w-full flex-col justify-center gap-0.5 rounded-xl border bg-white px-4 py-3 pr-12 text-left shadow-sm transition-colors ${
                urgent
                  ? "border-red-300 hover:border-red-400"
                  : "border-slate-200 hover:border-slate-300"
              }`}
            >
              <span className="flex items-center gap-1.5 text-[1.375rem] font-semibold leading-tight tabular-nums text-card-foreground">
                {display}
                <ChevronDown className="h-4 w-4 text-slate-500" />
                {urgent && <AlertTriangle className="h-5 w-5 text-red-700" />}
              </span>
              <span className="text-xs text-muted-foreground">Admitted · {tile.label}</span>
            </button>
          </PopoverTrigger>
          <InfoHint className="absolute right-4 top-4" text={hintText} />
        </div>
        <PopoverContent align="start" className="w-80 p-2">
          {list}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <Popover>
      <div className="relative inline-flex">
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-2.5 rounded-md border border-slate-300 bg-white px-3 py-2 shadow-[0_1px_0_rgba(15,23,42,0.03)] hover:bg-slate-50 transition-colors text-left"
          >
            {urgent ? (
              <AlertTriangle className="h-4 w-4 text-red-700 flex-none" />
            ) : (
              <Users className="h-4 w-4 text-slate-500 flex-none" />
            )}
            <div className="flex flex-col leading-none">
              <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-slate-600 font-semibold">
                Admitted · {tile.label}
                {/* room for the hint, which sits on top */}
                <span className="ml-0.5 h-[18px] w-[18px]" aria-hidden />
              </div>
              <div
                className={`text-lg font-bold tabular-nums flex items-center gap-1 ${urgent ? "text-red-700" : "text-slate-900"}`}
              >
                {display}
                <ChevronDown className="h-3 w-3 text-slate-400" />
              </div>
            </div>
          </button>
        </PopoverTrigger>
        <InfoHint className="absolute right-[13px] top-[9px]" text={hintText} />
      </div>
      <PopoverContent align="start" className="w-80 p-2">
        {list}
      </PopoverContent>
    </Popover>
  );
}
