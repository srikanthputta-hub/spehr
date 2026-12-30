import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import {
  STATUS_LABELS,
  packetKind,
  revisionOf,
  type PacketStatus,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { StatusBadge } from "@/components/common/StatusBadge";
import { buttonVariants } from "@/components/ui/button";
import { contentCaption, type AuthoredContent } from "@/lib/packet-content";
import { formatDateTime } from "@/lib/format";

/** Clipboard write with a textarea fallback (insecure origins, older browsers). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const btnNeutral = buttonVariants({ variant: "outline", size: "sm" });
export const btnPrimary = buttonVariants({ size: "sm" });
export const btnDanger = `${btnNeutral} text-critical`;
export const inputCls =
  "w-full rounded-md border border-input bg-surface px-2 py-1 text-sm text-ink placeholder:text-ink-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";
/** A link inside the text of the board. */
const linkCls = "font-semibold text-teal underline-offset-2 hover:underline";

/**
 * Copy button with a VISIBLE text label ("Copy", then "Copied") and a specific
 * accessible name. `what` names the thing copied, e.g. "clinical focus".
 */
export function CopyButton({
  text,
  what,
  label = "Copy",
  testId,
  className,
}: {
  text: string | (() => string);
  what: string;
  label?: string;
  testId?: string;
  className?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const onClick = async () => {
    const value = typeof text === "function" ? text() : text;
    const ok = await copyText(value);
    setState(ok ? "copied" : "failed");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2500);
  };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} ${what}`}
      data-testid={testId}
      data-copy-state={state}
      className={className ?? btnNeutral}
    >
      {state === "copied" ? (
        <Check className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden />
      )}
      <span>{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}</span>
      <span role="status" aria-live="polite" className="sr-only">
        {state === "copied"
          ? `${what} copied to clipboard`
          : state === "failed"
            ? `Could not copy ${what}`
            : ""}
      </span>
    </button>
  );
}

/** Only a packet that is stuck has a colour: one that waits for a person, or that was refused. */
export function StatusChip({ status }: { status: PacketStatus }) {
  return (
    <StatusBadge
      data-testid="status-chip"
      data-status={status}
      status={
        status === "rejected"
          ? "critical"
          : status === "needs_clinical_decision"
            ? "warning"
            : "neutral"
      }
      label={STATUS_LABELS[status]}
    />
  );
}

/** "New" or "New version" next to a packet title, so nobody creates a second copy of an existing set. */
export function PacketKindChip({ p }: { p: Pick<VsacPacket, "consumer_ref"> }) {
  const kind = packetKind(p);
  return (
    <span
      data-testid="kind-chip"
      data-kind={kind}
      className="mr-2 inline-block rounded-sm border border-line-strong px-1.5 align-middle text-2xs font-semibold leading-4 text-ink-2"
    >
      {kind === "revision" ? "New version" : kind === "requirement" ? "Required by spehr" : "New"}
    </span>
  );
}

/** "Revises OID 1.2.3" on a board row of a New-version item; nothing for a new value set. */
export function RevisesLine({ p }: { p: Pick<VsacPacket, "consumer_ref" | "title"> }) {
  const rev = revisionOf(p);
  if (!rev) return null;
  return (
    <div className="text-xs text-ink-2" data-testid="revises-oid" data-oid={rev.oid}>
      Revises OID <span className="break-all tabular-nums">{rev.oid}</span>
    </div>
  );
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : formatDateTime(d);
}

/** Deep link to one packet: /system-admin?tab=dictionary&subtab=autoterm&packet=<slug>. */
export function PacketLink({
  slug,
  title,
  children = "Open",
}: {
  slug: string;
  /** names the target for assistive tech and for an agent choosing between several "Open" links */
  title: string;
  children?: ReactNode;
}) {
  return (
    <Link
      to="/system-admin"
      search={{ tab: "dictionary", subtab: "autoterm", packet: slug }}
      aria-label={`${typeof children === "string" ? children : "Open"} ${title}`}
      className={linkCls}
      data-testid={`packet-link-${slug}`}
    >
      {children}
    </Link>
  );
}

export function BoardLink({ children }: { children: ReactNode }) {
  return (
    <Link
      to="/system-admin"
      search={{ tab: "dictionary", subtab: "autoterm" }}
      className={linkCls}
      data-testid="back-to-board"
    >
      {children}
    </Link>
  );
}

export function AttentionLink({ children }: { children: ReactNode }) {
  return (
    <Link
      to="/system-admin"
      search={{ tab: "dictionary", subtab: "autoterm", view: "attention" }}
      className={linkCls}
      data-testid="attention-link"
    >
      {children}
    </Link>
  );
}

/**
 * Shown when the database does not have what the board needs yet: the Phase 1 tables
 * or functions, or the Phase 1b verification columns. Always says WHY nothing is listed.
 */
export function SetupNotFinishedNotice({ detail }: { detail?: string }) {
  return (
    <div
      role="alert"
      data-testid="setup-not-finished"
      className="border-b border-warning-line bg-warning-soft px-3 py-2 text-sm text-ink"
    >
      <h3 className="font-semibold text-warning">Setup not finished</h3>
      <p>
        The database does not have background verification set up yet (the Phase 1b migration), so
        no value set can be shown as ready to author. Nothing is broken and nothing is lost. The
        list appears once the migration is applied and the background check has run.
      </p>
      {detail ? <p className="text-xs text-ink-2">Database said: {detail}</p> : null}
    </div>
  );
}

/**
 * What the Auto Terminologist authored for a requirement brief: size (codes or the rule), vocabulary, live matches and
 * one plain line on what the set will do for its consumer. A held brief shows why a person must look at it.
 */
export function ContentSummary({ content: c }: { content: AuthoredContent }) {
  const tables = Object.entries(c.live.by_table);
  return (
    <div
      data-testid="content-summary"
      data-status={c.status}
      className={`space-y-1 border-l-2 px-3 py-1.5 text-sm ${
        c.status === "held" ? "border-warning bg-warning-soft" : "border-line-strong bg-surface-2"
      }`}
    >
      <p className="font-semibold" data-testid="content-caption">
        {c.status === "held" ? contentCaption(c) : `Content: ${contentCaption(c)}`}
      </p>
      {c.what_it_will_do && (
        <p data-testid="content-what-it-does">
          <span className="font-semibold">What it will do: </span>
          {c.what_it_will_do}
        </p>
      )}
      {c.status === "authored" && tables.length > 0 && (
        <p className="text-xs text-ink-2" data-testid="content-live">
          Live matches: {tables.map(([t, n]) => `${t} ${n}`).join(" · ")}
          {c.live.lower_bound ? " (at least)" : ""}
        </p>
      )}
      {c.excluded.length > 0 && (
        <p className="text-xs text-ink-2" data-testid="content-excluded">
          {c.excluded.length} code{c.excluded.length === 1 ? "" : "s"} left out on purpose:{" "}
          {[...new Set(c.excluded.map((x) => x.reason))].slice(0, 4).join("; ")}
        </p>
      )}
    </div>
  );
}
