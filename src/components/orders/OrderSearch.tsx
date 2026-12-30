import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { Search, Star } from "lucide-react";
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
        <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-ink-3" />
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
          className="h-8 w-full rounded-md border border-input bg-surface pl-8 pr-20 text-sm text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        {searching && (
          <span className="absolute right-2.5 top-2 text-xs text-ink-3">Searching…</span>
        )}
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Orders to add"
        className={cn(
          "max-h-64 overflow-y-auto border-x border-b border-line-strong bg-surface",
          hits.length === 0 && "hidden",
        )}
      >
        {sections.map((s) => (
          <div key={s.title ?? "hits"} role="group" aria-label={s.title ?? "Results"}>
            {s.title && (
              <div className="border-b border-line bg-surface-3 px-2 py-0.5 text-xs font-semibold text-ink-2">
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
                    "flex items-center border-b border-line last:border-0",
                    i === at ? "bg-teal-soft" : "hover:bg-surface-3",
                  )}
                >
                  <div
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === at}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add(h)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1"
                  >
                    <span className="w-[68px] shrink-0 text-xs text-ink-3">{h.type}</span>
                    <span className="min-w-0 text-sm">
                      <span className="font-semibold">{h.label}</span>{" "}
                      <span className="text-ink-2">{h.detail}</span>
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
        <p className="mt-1 text-xs text-ink-2">
          The national drug and test lists could not be reached. Showing this hospital's own lists.
        </p>
      )}
      {q.length < 2 && favorites.error && (
        <p className="mt-1 text-xs text-ink-2">{favorites.error}</p>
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
      className="grid h-7 w-7 shrink-0 cursor-pointer place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink"
    >
      <Star className={cn("h-4 w-4", on && "fill-current text-ink")} />
    </button>
  );
}
