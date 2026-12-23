import { useState } from "react";
import { Bookmark, Check, ChevronDown, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFacility } from "@/lib/facility-context";
import { cn } from "@/lib/utils";
import {
  ACUITY_OPTIONS,
  NO_FILTER,
  STATUS_OPTIONS,
  isFiltered,
  presetsStore,
  savePreset,
  type CensusFilter,
  type CensusPreset,
} from "./census-filters";
import { useLocalStore } from "./local-store";

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (v: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "h-8 min-w-0 max-w-full cursor-pointer rounded-md border bg-card px-2 text-xs text-foreground",
        value ? "border-teal font-semibold" : "border-input",
      )}
    >
      <option value="">{label}: any</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** Department, acuity and status of a floor census, with named presets kept in this browser. */
export function CensusFilterBar({
  value,
  onChange,
  departments,
  shown,
  total,
}: {
  value: CensusFilter;
  onChange: (f: CensusFilter) => void;
  departments: string[];
  shown: number;
  total: number;
}) {
  const { facility, setFacility } = useFacility();
  const presets = useLocalStore(presetsStore);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  const isCurrent = (p: CensusPreset) =>
    p.facility === facility &&
    p.department === value.department &&
    p.acuity === value.acuity &&
    p.status === value.status;
  const current = isFiltered(value) ? presets.find(isCurrent) : undefined;

  const apply = (p: CensusPreset) => {
    if (p.facility !== facility) setFacility(p.facility);
    onChange({ department: p.department, acuity: p.acuity, status: p.status });
    setOpen(false);
  };
  const describe = (p: CensusPreset) =>
    [
      p.facility,
      p.department,
      ACUITY_OPTIONS.find((o) => o.value === p.acuity)?.label,
      STATUS_OPTIONS.find((o) => o.value === p.status)?.label,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div
      role="group"
      aria-label="Census filters"
      data-testid="census-filters"
      className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 max-w-full text-xs">
            <Bookmark className="h-3.5 w-3.5" />
            <span className="truncate">{current?.name ?? "Saved filters"}</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 max-w-[calc(100vw-1.5rem)] p-2">
          {presets.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              No saved filters in this browser yet.
            </p>
          ) : (
            <ul className="max-h-64 overflow-y-auto">
              {presets.map((p) => (
                <li key={p.name} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => apply(p)}
                    className="min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1.5 text-left hover:bg-muted"
                  >
                    <span className="flex items-center gap-1.5 text-sm">
                      <span className="truncate">{p.name}</span>
                      {isCurrent(p) && <Check className="h-3.5 w-3.5 shrink-0" aria-label="On" />}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">{describe(p)}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete saved filter ${p.name}`}
                    onClick={() => presetsStore.set((l) => l.filter((x) => x.name !== p.name))}
                    className="grid h-8 w-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-critical"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="mt-2 flex gap-2 border-t border-border pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              presetsStore.set((l) => savePreset(l, { ...value, facility, name }));
              setName("");
              setOpen(false);
            }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              aria-label="Name for the current filters"
              placeholder="Name the current filters"
              className="h-8 text-xs"
            />
            <Button type="submit" size="sm" className="h-8" disabled={!name.trim()}>
              Save
            </Button>
          </form>
        </PopoverContent>
      </Popover>
      <FilterSelect
        label="Department"
        value={value.department}
        options={departments.map((d) => ({ value: d, label: d }))}
        onChange={(department) => onChange({ ...value, department })}
      />
      <FilterSelect
        label="Acuity"
        value={value.acuity}
        options={ACUITY_OPTIONS}
        onChange={(v) => onChange({ ...value, acuity: v as CensusFilter["acuity"] })}
      />
      <FilterSelect
        label="Status"
        value={value.status}
        options={STATUS_OPTIONS}
        onChange={(v) => onChange({ ...value, status: v as CensusFilter["status"] })}
      />
      {isFiltered(value) && (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs"
            onClick={() => onChange(NO_FILTER)}
          >
            <X className="h-3.5 w-3.5" /> Clear filters
          </Button>
          <span className="text-xs text-muted-foreground" role="status">
            Showing {shown} of {total} patients
          </span>
        </>
      )}
    </div>
  );
}
