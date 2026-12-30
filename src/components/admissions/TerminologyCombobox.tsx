/**
 * Type-ahead combobox used by the admission form. Backed by the
 * `useTerminologySearch` hook (umls-proxy `search`). Falls back to plain
 * text entry when the proxy call fails — submission is never blocked.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { useTerminologySearch } from "@/hooks/useTerminologySearch";
import type { TerminologyHit, TerminologySab } from "@/lib/terminology-search";
import { cn } from "@/lib/utils";

export interface TerminologyComboboxProps {
  id?: string;
  name?: string;
  /** The accessible name, where no label points at `id`. */
  label?: string;
  value: string;
  onChange: (text: string) => void;
  onSelect: (hit: TerminologyHit) => void;
  sabs: TerminologySab;
  placeholder?: string;
  className?: string;
  clearOnSelect?: boolean;
}

export function TerminologyCombobox({
  id,
  name,
  label,
  value,
  onChange,
  onSelect,
  sabs,
  placeholder,
  className,
  clearOnSelect,
}: TerminologyComboboxProps) {
  const { query, setQuery, results, loading, error, clear } = useTerminologySearch({ sabs });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);

  // Keep the internal query in sync with the parent-controlled text.
  useEffect(() => {
    if (value !== query) setQuery(value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  useEffect(() => {
    setActive(0);
  }, [results]);

  const commit = (hit: TerminologyHit) => {
    onSelect(hit);
    if (clearOnSelect) {
      onChange("");
      clear();
    } else {
      onChange(hit.display);
      setQuery(hit.display);
    }
    setOpen(false);
  };

  const showDropdown = open && query.trim().length >= 2;

  return (
    <div ref={wrapRef} className={cn("relative", className)}>
      <Input
        id={id}
        name={name}
        aria-label={label}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showDropdown}
        aria-controls={showDropdown ? listId : undefined}
        aria-activedescendant={
          showDropdown && results.length > 0 ? `${listId}-${active}` : undefined
        }
        autoComplete="off"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!showDropdown || results.length === 0) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, results.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            commit(results[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder={placeholder}
      />
      {showDropdown && (
        <div className="absolute z-40 mt-0.5 max-h-64 w-full min-w-64 overflow-y-auto rounded-md border border-line-strong bg-popover text-sm shadow-lg">
          {(error || results.length === 0) && (
            <p role="status" className="px-2 py-1.5 text-ink-2">
              {error
                ? "The code search did not answer. You can type the text freely."
                : loading
                  ? "Searching…"
                  : "No code matches. The text is kept as typed."}
            </p>
          )}
          <ul id={listId} role="listbox" aria-label="Matching terms">
            {results.map((r, i) => (
              <li
                key={`${r.system}-${r.code}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commit(r);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn("cursor-pointer px-2 py-1", i === active && "bg-teal-soft")}
              >
                <span className="text-ink">{r.display}</span>{" "}
                <span className="text-xs text-ink-2">
                  {r.system} {r.code}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
