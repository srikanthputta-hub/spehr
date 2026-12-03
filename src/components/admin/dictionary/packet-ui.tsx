import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import { STATUS_LABELS, type PacketPriority, type PacketStatus } from "@/lib/vsac-packets";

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

export const btnBase =
  "inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50";
export const btnNeutral = `${btnBase} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;
export const btnPrimary = `${btnBase} border-[#0c2340] bg-[#0c2340] text-white hover:bg-[#12335c]`;
export const btnDanger = `${btnBase} border-red-300 bg-white text-red-700 hover:bg-red-50`;
export const inputCls =
  "w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500";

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

const STATUS_TONE: Record<PacketStatus, string> = {
  draft: "border-slate-300 bg-slate-100 text-slate-700",
  needs_clinical_decision: "border-amber-300 bg-amber-50 text-amber-800",
  ready_to_author: "border-sky-300 bg-sky-50 text-sky-800",
  authoring_in_vsac: "border-indigo-300 bg-indigo-50 text-indigo-800",
  submitted_for_steward: "border-violet-300 bg-violet-50 text-violet-800",
  published: "border-teal-300 bg-teal-50 text-teal-800",
  imported: "border-emerald-300 bg-emerald-50 text-emerald-800",
  bound: "border-emerald-400 bg-emerald-100 text-emerald-900",
  rejected: "border-red-300 bg-red-50 text-red-800",
  withdrawn: "border-slate-300 bg-slate-100 text-slate-500",
};

export function StatusChip({ status }: { status: PacketStatus }) {
  return (
    <span
      data-testid="status-chip"
      data-status={status}
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[status]}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

const PRIORITY_TONE: Record<PacketPriority, string> = {
  error: "border-red-400 bg-red-50 text-red-800",
  high: "border-orange-300 bg-orange-50 text-orange-800",
  normal: "border-slate-300 bg-white text-slate-700",
  low: "border-slate-200 bg-slate-50 text-slate-500",
};

export function PriorityChip({ priority }: { priority: PacketPriority }) {
  return (
    <span
      data-testid="priority-chip"
      data-priority={priority}
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${PRIORITY_TONE[priority]}`}
    >
      {priority}
    </span>
  );
}

/** "3 days ago" style age from an ISO timestamp. */
export function ageLabel(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "unknown";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "unknown";
  const mins = Math.max(0, Math.floor((now - t) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.floor(hrs / 24);
  if (days < 60) return `${days} day${days === 1 ? "" : "s"} ago`;
  return `${Math.floor(days / 30)} months ago`;
}

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

/** Deep link to one packet: /system-admin?tab=dictionary&subtab=autoterm&packet=<slug>. */
export function PacketLink({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <Link
      to="/system-admin"
      search={{ tab: "dictionary", subtab: "autoterm", packet: slug }}
      className="font-semibold text-sky-700 underline underline-offset-2 hover:text-sky-900"
      data-testid={`packet-link-${slug}`}
    >
      {children}
    </Link>
  );
}

export function InboxLink({ children }: { children: ReactNode }) {
  return (
    <Link
      to="/system-admin"
      search={{ tab: "dictionary", subtab: "autoterm" }}
      className="font-semibold text-sky-700 underline underline-offset-2 hover:text-sky-900"
      data-testid="back-to-inbox"
    >
      {children}
    </Link>
  );
}

/** Shown when the Phase 1 tables / RPCs are not in the database yet. */
export function MigrationMissingNotice({ detail }: { detail?: string }) {
  return (
    <div
      role="alert"
      data-testid="migration-missing"
      className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
    >
      <h3 className="font-semibold">VSAC authoring packets are not set up in the database yet</h3>
      <p className="mt-1">
        The Phase 1 migration (tables <code>vsac_authoring_packets</code>, <code>audit_events</code>
        , <code>terminology_decisions</code> and the <code>packet_*</code> functions) has not been
        applied to this database. Nothing is broken: the rest of the Medical Dictionary works as
        before. The Steward Inbox and packets will appear once the migration is applied.
      </p>
      {detail ? <p className="mt-1 text-xs text-amber-800">Database said: {detail}</p> : null}
    </div>
  );
}
