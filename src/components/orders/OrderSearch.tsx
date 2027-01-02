import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { Loader2, Search, Star } from "lucide-react";
import { useAutoApiEnabled } from "@/hooks/useAutomationEnabled";
import {
  BUILT_IN_HITS,
  freeTextHits,
  hitFor,
  loadCatalog,
  searchHits,
  searchRemote,
  type SearchHit,
} from "@/lib/order-search";
import { favoriteKey, itemDetail, type OrderItem } from "@/lib/order-basket";
import { cn } from "@/lib/utils";
import type { Favorites } from "./useFavorites";

const TYPE_CLS: Record<SearchHit["type"], string> = {
  Medication: "bg-blue-100 text-blue-900",
  Lab: "bg-violet-100 text-violet-900",
  Imaging: "bg-cyan-100 text-cyan-900",
  Panel: "bg-violet-100 text-violet-900",
  "Order set": "bg-slate-200 text-slate-900",
};

type Section = { title: string | null; hits: SearchHit[] };

/** Type to search, arrows to move, Enter to add. With nothing typed: favourites and recent orders. */
export function OrderSearch({
  inputRef,
  favorites,
  onAdd,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  favorites: Favorites;
  onAdd: (hit: SearchHit) => void;
}) {
  const listId = useId();
  const autoApi = useAutoApiEnabled();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [catalog, setCatalog] = useState<SearchHit[]>(BUILT_IN_HITS);
  const [remote, setRemote] = useState<{ query: string; hits: SearchHit[]; failed: boolean }>({
    query: "",
    hits: [],
    failed: false,
  });
  const listRef = useRef<HTMLDivElement>(null);
  const q = query.trim();

  useEffect(() => {
    let cancelled = false;
    loadCatalog(autoApi)
      .then((hits) => !cancelled && setCatalog(hits))
      .catch((e) => console.warn("[order-search] catalogue not read", e));
    return () => {
      cancelled = true;
    };
  }, [autoApi]);

  useEffect(() => {
    if (q.length < 2) return;
    const abort = new AbortController();
    const t = setTimeout(() => {
      searchRemote(q, AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]))
        .then((hits) => !abort.signal.aborted && setRemote({ query: q, hits, failed: false }))
        .catch(() => !abort.signal.aborted && setRemote({ query: q, hits: [], failed: true }));
    }, 250);
    return () => {
      clearTimeout(t);
      abort.abort();
    };
  }, [q]);

  const searching = q.length >= 2 && remote.query !== q;
  const sections = useMemo((): Section[] => {
    if (q.length < 2)
      return [
        { title: "My favourites", hits: favorites.items.map((i) => star(i, "fav")) },
        { title: "Recent orders", hits: favorites.recent.map((i) => star(i, "recent")) },
      ].filter((s) => s.hits.length > 0);
    const local = searchHits(catalog, q);
    const known = new Set(local.map((h) => `${h.type}|${h.label.toLowerCase()}`));
    const more =
      remote.query === q
        ? remote.hits.filter((h) => !known.has(`${h.type}|${h.label.toLowerCase()}`))
        : [];
    // "As typed" is offered only once every list has answered, so Enter never picks it by accident.
    return [
      { title: null, hits: [...local, ...more, ...(remote.query === q ? freeTextHits(q) : [])] },
    ];
  }, [q, catalog, remote, favorites.items, favorites.recent]);

  const hits = sections.flatMap((s) => s.hits);
  const at = Math.min(active, hits.length - 1);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const add = (hit: SearchHit) => {
    onAdd(hit);
    setQuery("");
    setActive(-1);
    inputRef.current?.focus();
  };

  let n = -1;
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          ref={inputRef}
          value={query}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={listId}
          aria-activedescendant={at >= 0 ? `${listId}-${at}` : undefined}
          aria-label="Search orders"
          autoComplete="off"
          placeholder="Search medications, labs, imaging, panels and order sets"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(e.target.value.trim() ? 0 : -1);
          }}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setActive(Math.max(0, Math.min(hits.length - 1, at + step)));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (hits[at]) add(hits[at]);
            }
          }}
          className="h-9 w-full rounded-md border border-slate-300 bg-white pl-8 pr-8 text-sm text-slate-900 shadow-xs"
        />
        {searching && (
          <span className="absolute inset-y-0 right-2.5 flex items-center">
            <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
          </span>
        )}
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Orders to add"
        className={cn(
          "mt-1 max-h-60 overflow-y-auto rounded-md border border-slate-200 bg-white",
          hits.length === 0 && "hidden",
        )}
      >
        {sections.map((s) => (
          <div key={s.title ?? "hits"} role="group" aria-label={s.title ?? "Results"}>
            {s.title && (
              <div className="bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600">
                {s.title}
              </div>
            )}
            {s.hits.map((h) => {
              n += 1;
              const i = n;
              return (
                <div
                  key={h.key}
                  className={cn(
                    "flex items-center border-b border-slate-100 last:border-0",
                    i === at ? "bg-blue-50" : "hover:bg-slate-50",
                  )}
                >
                  <div
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === at}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add(h)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2.5 py-1.5"
                  >
                    <span
                      className={cn(
                        "w-20 shrink-0 rounded-md px-1 py-0.5 text-center text-[11px] font-semibold",
                        TYPE_CLS[h.type],
                      )}
                    >
                      {h.type}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[max(0.8125rem,11px)] font-medium text-slate-900">
                        {h.label}
                      </span>
                      <span className="block truncate text-[11px] text-slate-600">{h.detail}</span>
                    </span>
                  </div>
                  {h.lines.length === 1 && (
                    <StarButton item={h.lines[0].item} favorites={favorites} />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {q.length >= 2 && remote.query === q && remote.failed && (
        <p className="mt-1 text-[11px] text-slate-600">
          The national drug and test lists could not be reached. Showing this hospital's own lists.
        </p>
      )}
      {q.length < 2 && favorites.error && (
        <p className="mt-1 text-[11px] text-slate-600">{favorites.error}</p>
      )}
    </div>
  );
}

const star = (item: OrderItem, from: string): SearchHit => ({
  ...hitFor(item),
  key: `${from}|${favoriteKey(item)}`,
  detail: itemDetail(item),
});

export function StarButton({ item, favorites }: { item: OrderItem; favorites: Favorites }) {
  const on = favorites.has(item);
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? "Remove from my favourites" : "Add to my favourites"}
      title={on ? "Remove from my favourites" : "Add to my favourites"}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => favorites.toggle(item)}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-amber-600"
    >
      <Star className={cn("h-4 w-4", on && "fill-amber-400 text-amber-600")} />
    </button>
  );
}
