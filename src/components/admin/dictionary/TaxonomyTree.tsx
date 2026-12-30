import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { FHIR_SYSTEM_URI } from "@/lib/fhir-bundle";
import { buildTaxonomy, type TaxonomyLeaf } from "@/lib/terminology-taxonomy";
import { CODE_SYSTEMS, SYSTEM_USE, type DictEntry } from "./code-systems";
import type { RecentCodes } from "./use-dictionary";

const cell = "border-b border-line px-2 py-0.5";

/** The dictionary as a tree: code system, category, code. */
export function TaxonomyTree({
  rows,
  recent,
  onDelete,
}: {
  /** Null until they have been read. */
  rows: DictEntry[] | null;
  recent: RecentCodes | null;
  onDelete: (id: string) => void;
}) {
  const [recentOnly, setRecentOnly] = useState(true);
  const [closed, setClosed] = useState<Set<string>>(
    () => new Set(CODE_SYSTEMS.filter((s) => s !== "ICD-10")),
  );
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const toggle = (key: string) =>
    setClosed((all) => {
      const next = new Set(all);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const roots = buildTaxonomy(
    rows ?? [],
    recent?.bySystem ?? {},
    {},
    [...CODE_SYSTEMS],
    recentOnly,
  );
  const matches = (l: TaxonomyLeaf) =>
    !q || l.code.toLowerCase().includes(q) || l.display.toLowerCase().includes(q);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-surface px-2 py-1 text-xs text-ink-2">
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find code or name"
          aria-label="Find a code or name in the tree"
          className="h-7 w-full text-xs sm:w-64"
        />
        <label className="flex items-center gap-1.5">
          <Switch checked={recentOnly} onCheckedChange={setRecentOnly} />
          Only codes used by the latest {recent ? recent.admissions : ""} admissions
        </label>
      </div>
      {!rows || (recentOnly && !recent) ? (
        <div role="status" aria-label="Loading the dictionary" className="space-y-2 p-3">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-4 w-80" />
          <Skeleton className="h-4 w-72" />
        </div>
      ) : (
        <table className="w-full border-separate border-spacing-0 bg-surface text-left text-sm text-ink-2">
          <caption className="sr-only">Codes by code system and category</caption>
          <thead>
            <tr className="bg-surface-3 text-xs">
              <th scope="col" className={`${cell} w-44 py-1 font-semibold max-sm:w-32`}>
                Code
              </th>
              <th scope="col" className={`${cell} py-1 font-semibold`}>
                Name
              </th>
              <th scope="col" className={`${cell} w-24 py-1 font-semibold max-sm:hidden`}>
                Status
              </th>
              <th scope="col" className={`${cell} w-40 py-1 font-semibold max-md:hidden`}>
                Recent use
              </th>
              <th scope="col" className={`${cell} w-20 py-1`}>
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          {roots.map((root) => {
            const open = !!q || !closed.has(root.system);
            return (
              <tbody key={root.system}>
                <Branch
                  open={open}
                  onToggle={() => toggle(root.system)}
                  name={root.system}
                  note={`${SYSTEM_USE[root.system]}. ${root.totalCodes} code${root.totalCodes === 1 ? "" : "s"}. ${FHIR_SYSTEM_URI[root.system] ?? ""}`}
                  strong
                />
                {open && root.categories.length === 0 && (
                  <tr>
                    <td colSpan={5} className={`${cell} pl-8 text-ink-3`}>
                      {recentOnly
                        ? "The latest admissions use none of these codes."
                        : "No codes in the dictionary."}
                    </td>
                  </tr>
                )}
                {open &&
                  root.categories.map((cat) => {
                    const key = `${root.system}::${cat.name}`;
                    const found = cat.leaves.filter(matches);
                    if (q && found.length === 0) return null;
                    const catOpen = !!q || !closed.has(key);
                    return [
                      <Branch
                        key={key}
                        open={catOpen}
                        onToggle={() => toggle(key)}
                        name={cat.name}
                        note={
                          q ? `${found.length} of ${cat.leaves.length}` : `${cat.leaves.length}`
                        }
                      />,
                      ...(catOpen
                        ? found.map((leaf) => (
                            <Leaf key={leaf.id} leaf={leaf} onDelete={() => onDelete(leaf.id)} />
                          ))
                        : []),
                    ];
                  })}
              </tbody>
            );
          })}
        </table>
      )}
    </div>
  );
}

function Branch({
  open,
  onToggle,
  name,
  note,
  strong = false,
}: {
  open: boolean;
  onToggle: () => void;
  name: string;
  note: string;
  strong?: boolean;
}) {
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <tr className={strong ? "bg-surface-2" : undefined}>
      <td colSpan={5} className="border-b border-line p-0">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className={`flex min-h-7 w-full cursor-pointer items-center gap-1.5 px-2 text-left hover:bg-teal-soft ${strong ? "" : "pl-6"}`}
        >
          <Arrow className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
          <span className="font-semibold text-ink">{name}</span>
          <span className="min-w-0 break-words text-xs text-ink-3">{note}</span>
        </button>
      </td>
    </tr>
  );
}

function Leaf({ leaf, onDelete }: { leaf: TaxonomyLeaf; onDelete: () => void }) {
  const retired = /^(deprecated|retired|inactive)$/i.test(leaf.status);
  return (
    <tr className="hover:bg-teal-soft">
      <td className={`${cell} break-all pl-12 tabular-nums text-ink max-sm:pl-8`}>{leaf.code}</td>
      <td className={cell}>{leaf.display}</td>
      <td className={`${cell} max-sm:hidden`}>
        {retired ? (
          <StatusBadge status="warning" label={leaf.status} />
        ) : (
          <span className="first-letter:uppercase inline-block">{leaf.status}</span>
        )}
      </td>
      <td className={`${cell} max-md:hidden`}>{leaf.recentlyUsed && "Latest admissions"}</td>
      <td className={`${cell} text-right`}>
        <Button
          size="sm"
          variant="ghost"
          className="h-6"
          aria-label={`Remove ${leaf.code} ${leaf.display}`}
          onClick={onDelete}
        >
          Remove
        </Button>
      </td>
    </tr>
  );
}
