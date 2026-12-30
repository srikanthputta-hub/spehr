import { ChevronDown } from "lucide-react";
import { Link } from "@tanstack/react-router";
import {
  cohortIsUrgent,
  useCohort,
  useCohortTiles,
  type CohortTile,
  type HighAcuityPatient,
} from "@/hooks/useCohortCounts";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface Props {
  className?: string;
  facilityName?: string;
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
  if (loading && patients === null) return <p className="p-2 text-sm text-ink-3">Loading…</p>;
  if (patients === null)
    return (
      <p role="alert" className="p-2 text-sm text-critical">
        The patients could not be read. The next try is within a minute.
      </p>
    );
  if (patients.length === 0)
    return (
      <p className="p-2 text-sm text-ink-3">
        No {noun} admissions{facilityName ? ` at ${facilityName}` : ""}.
      </p>
    );
  return (
    <ul className="max-h-72 overflow-y-auto">
      {patients.map((p) => (
        <li key={p.mrn} className="border-b border-line last:border-b-0">
          <Link
            to="/patient/$mrn"
            params={{ mrn: p.mrn }}
            title="Open chart"
            className="block px-2 py-1 hover:bg-teal-soft"
          >
            <span className="block text-sm font-semibold text-ink">{patientLabel(p)}</span>
            <span className="block text-xs tabular-nums text-ink-2">
              {p.mrn}
              {p.room ? `, room ${p.room}` : ""}
            </span>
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
export default function CohortCountsStrip({ className = "", facilityName }: Props) {
  const tiles = useCohortTiles();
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
        <CohortTileView key={t.key} tile={t} facilityName={facilityName} />
      ))}
    </section>
  );
}

function CohortTileView({ tile, facilityName }: { tile: CohortTile; facilityName?: string }) {
  const { count, patients, loading } = useCohort(tile.valueSetName, facilityName);
  const noun = tile.label.toLowerCase();
  const urgent = cohortIsUrgent(tile.key, count);
  const display = loading && count === null ? "…" : count === null ? "Not known" : String(count);
  const examples = tile.description ? ` (${tile.description})` : "";
  const hintText = `Currently admitted patients who have at least one active condition or admission code in the published "${tile.valueSetName}" value set${examples}.${scopeSuffix(facilityName)} Click the tile to see the matched patients.`;
  const list = (
    <PatientList patients={patients} loading={loading} facilityName={facilityName} noun={noun} />
  );

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" title={hintText}>
          {tile.label}:{" "}
          <span className={urgent ? "font-bold text-critical" : "font-semibold"}>{display}</span>
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        {list}
      </PopoverContent>
    </Popover>
  );
}
