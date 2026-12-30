import { useCallback, useEffect, useState } from "react";
import { InlineError } from "@/components/common/InlineError";
import { authoredContentOf } from "@/lib/packet-content";
import {
  PacketApiError,
  attentionReason,
  authoredStatusLabel,
  getPacketBySlug,
  packetMode,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { EntryPage } from "./EntryPage";
import { PacketNav, Reveal } from "./packet-parts";
import {
  ContentSummary,
  PacketKindChip,
  SetupNotFinishedNotice,
  StatusChip,
  formatWhen,
} from "./packet-ui";
import { PacketHumanPanel } from "./PacketHumanPanel";
import { PacketTimeline } from "./PacketTimeline";
import { ReviewerExtras, SpecReadOnly } from "./ReviewerExtras";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; packet: VsacPacket }
  | { kind: "notfound" }
  | { kind: "setup"; detail: string }
  | { kind: "error"; message: string };

/** A packet that is authored, needs attention or is closed. The decisions are made here, never on the entry form. */
function HumanPage({
  p,
  mode,
  onPacket,
}: {
  p: VsacPacket;
  mode: "authored" | "attention" | "closed";
  onPacket: (next: VsacPacket) => void;
}) {
  const reason = mode === "attention" ? attentionReason(p) : null;
  return (
    <article
      aria-labelledby="packet-title"
      data-testid="packet-view"
      data-mode={mode}
      data-slug={p.slug}
      data-status={p.status}
      data-human-only="true"
    >
      <PacketNav toAttention={mode === "attention"} />

      <header className="space-y-1 border-b border-line bg-surface px-3 py-2">
        <h2 id="packet-title" className="break-words text-lg font-semibold text-ink">
          <PacketKindChip p={p} />
          {p.title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={p.status} />
          {mode === "authored" && (
            <span className="text-xs text-ink-2" data-testid="authored-summary">
              {authoredStatusLabel(p.status)} · by {p.authored_by ?? "author not recorded"} ·{" "}
              {formatWhen(p.authored_at)}
            </span>
          )}
        </div>
        {reason && (
          <div data-testid="attention-reason-block" className="text-sm text-ink-2">
            <p className="font-semibold">{reason.headline}</p>
            {reason.details.length > 0 && (
              <ul className="list-disc pl-5 text-xs">
                {reason.details.map((d, i) => (
                  <li key={i} className="break-words">
                    {d}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {mode === "closed" && (
          <p className="text-sm text-ink-2">This packet is closed and cannot change.</p>
        )}
        {authoredContentOf(p) && <ContentSummary content={authoredContentOf(p)!} />}
      </header>

      {p.verification_status === null && mode === "attention" && <SetupNotFinishedNotice />}

      <PacketHumanPanel packet={p} onPacket={onPacket} />

      {mode === "authored" && <PacketTimeline packet={p} />}

      <Reveal
        testId="packet-details"
        label={mode === "authored" ? "Show what was authored" : "Show packet details"}
      >
        <SpecReadOnly p={p} />
        <ReviewerExtras p={p} />
        {mode !== "authored" && <PacketTimeline packet={p} />}
      </Reveal>
    </article>
  );
}

/** One packet. Only one that is ready and verified gets the entry form. */
export function PacketView({ slug }: { slug: string }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  const load = useCallback(async () => {
    try {
      const packet = await getPacketBySlug(slug);
      setState(packet ? { kind: "ready", packet } : { kind: "notfound" });
    } catch (e) {
      if (e instanceof PacketApiError && e.migrationMissing) {
        setState({ kind: "setup", detail: e.message });
      } else {
        setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    }
  }, [slug]);

  useEffect(() => {
    setState({ kind: "loading" });
    void load();
  }, [load]);

  if (state.kind === "loading") {
    return (
      <div data-testid="packet-loading">
        <PacketNav />
        <p role="status" className="p-3 text-sm text-ink-3">
          Loading…
        </p>
      </div>
    );
  }
  if (state.kind === "setup") {
    return (
      <div>
        <PacketNav />
        <SetupNotFinishedNotice detail={state.detail} />
      </div>
    );
  }
  if (state.kind === "error") {
    return (
      <div>
        <PacketNav />
        <div data-testid="packet-error" className="p-2">
          <InlineError
            message={`Could not load this item: ${state.message}`}
            onRetry={() => void load()}
          />
        </div>
      </div>
    );
  }
  if (state.kind === "notfound") {
    return (
      <div>
        <PacketNav />
        <div role="alert" data-testid="packet-notfound" className="px-3 py-2 text-sm text-ink-2">
          There is no item with that name. Go back to the board and pick one from the list.
        </div>
      </div>
    );
  }

  const p = state.packet;
  const mode = packetMode(p);
  // The ONLY branch that renders the entry spec (codes, purpose fields) is `to_author`, chosen by
  // the same `isToAuthor` gate as the board list: ready AND verified.
  if (mode === "to_author") return <EntryPage p={p} />;
  return (
    <HumanPage p={p} mode={mode} onPacket={(next) => setState({ kind: "ready", packet: next })} />
  );
}
