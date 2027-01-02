import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Bookmark, Check, Link2, X } from "lucide-react";
import { filtersFromSearch, type Filters } from "./store";
import {
  MAX_NAME,
  MAX_VIEWS,
  parseViews,
  PRESETS,
  readStored,
  sameView,
  serializeViews,
  VIEWS_KEY,
  viewUrl,
  withView,
  writeStored,
  type SavedView,
} from "./views";
import { toolbarButton } from "./tokens";

/** Presets, the reader's own named views, and a link to the current one. */
export function ViewsMenu({
  filters,
  onApply,
  container,
}: {
  filters: Filters;
  onApply: (f: Filters) => void;
  /** The dashboard root, so the menu takes its theme. */
  container: HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<SavedView[]>(() => parseViews(readStored(VIEWS_KEY)));
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [link, setLink] = useState<string | null>(null);

  const store = (next: SavedView[], done: string) => {
    setViews(next);
    setMessage(
      writeStored(VIEWS_KEY, serializeViews(next))
        ? done
        : "This browser does not allow saving, so the list lasts for this visit only.",
    );
  };
  const save = () => {
    const clean = name.trim();
    if (!clean) return setMessage("Give the view a name first.");
    const next = withView(views, clean, filters);
    if (next === views) return setMessage(`${MAX_VIEWS} views is the limit. Delete one first.`);
    store(next, next.length === views.length ? `Replaced "${clean}".` : `Saved "${clean}".`);
    setName("");
  };
  const copy = async () => {
    const url = viewUrl(window.location.href, filters);
    try {
      await navigator.clipboard.writeText(url);
      setLink(null);
      setMessage("Link copied.");
    } catch {
      setLink(url);
      setMessage("Copy the link below.");
    }
  };
  const row =
    "flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-nd-hover";
  const entry = (label: string, f: Filters) => {
    const on = sameView(f, filters);
    return (
      <button
        type="button"
        className={`${row} ${on ? "font-semibold" : ""}`}
        aria-current={on || undefined}
        onClick={() => {
          onApply(f);
          setOpen(false);
        }}
      >
        <span className="truncate">{label}</span>
        {on && <Check className="ml-auto h-3.5 w-3.5 flex-none" aria-hidden />}
      </button>
    );
  };
  const head = "px-2 pb-1 pt-2 text-xs font-medium text-nd-ink-2";

  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setMessage("");
        setLink(null);
        if (o) setViews(parseViews(readStored(VIEWS_KEY))); // another tab may have saved one
      }}
    >
      <Popover.Trigger className={toolbarButton}>
        <Bookmark className="h-[15px] w-[15px]" aria-hidden />
        Views
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={16}
          aria-label="Saved views"
          className="z-40 max-h-[70vh] w-[min(300px,calc(100vw-32px))] overflow-y-auto rounded-lg border border-nd-line-2 bg-nd-card p-2 text-[max(0.8125rem,11px)] text-nd-ink shadow-xl"
        >
          <h2 className={`${head} pt-1`}>Ready made</h2>
          <ul>
            {PRESETS.map((p) => (
              <li key={p.name} className="flex">
                {entry(p.name, p.filters)}
              </li>
            ))}
          </ul>
          <h2 className={head}>Yours, in this browser</h2>
          {views.length ? (
            <ul>
              {views.map((v) => (
                <li key={v.name} className="flex items-center">
                  {entry(v.name, filtersFromSearch(v.search))}
                  <button
                    type="button"
                    aria-label={`Delete view: ${v.name}`}
                    className="grid h-7 w-7 flex-none place-items-center rounded text-nd-ink-2 hover:bg-nd-hover hover:text-nd-ink"
                    onClick={() =>
                      store(
                        views.filter((x) => x !== v),
                        `Deleted "${v.name}".`,
                      )
                    }
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2 pb-1 text-xs text-nd-ink-2">
              None yet. Set the view, page, window and filters, then save them under a name.
            </p>
          )}
          <form
            className="mt-2 flex gap-1.5 border-t border-nd-line px-2 pt-3"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={MAX_NAME}
              aria-label="Name for the current view"
              placeholder="Name this view"
              className="h-8 min-w-0 flex-1 rounded-md border border-nd-line-2 bg-nd-card px-2 placeholder:text-nd-ink-2"
            />
            <button type="submit" className={toolbarButton}>
              Save
            </button>
          </form>
          <div className="px-2 pb-1 pt-2">
            <button type="button" className={toolbarButton} onClick={() => void copy()}>
              <Link2 className="h-[15px] w-[15px]" aria-hidden />
              Copy link to this view
            </button>
            {link && (
              <input
                readOnly
                value={link}
                aria-label="Link to this view"
                onFocus={(e) => e.target.select()}
                className="mt-2 h-8 w-full rounded-md border border-nd-line-2 bg-nd-card px-2 text-xs"
              />
            )}
            <p role="status" className="mt-1.5 min-h-[17px] text-xs text-nd-ink-2">
              {message}
            </p>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
