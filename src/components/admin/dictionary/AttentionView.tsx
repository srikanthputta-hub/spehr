import {
  attentionReason,
  beingVerified,
  needsAttention,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { InlineError } from "@/components/common/InlineError";
import { EmptyNote, rowCls } from "@/components/admin/dictionary/board-ui";
import { PacketChromeGuide } from "@/components/admin/dictionary/PacketChromeGuide";
import {
  BoardLink,
  PacketLink,
  SetupNotFinishedNotice,
  StatusChip,
} from "@/components/admin/dictionary/packet-ui";
import { usePackets } from "@/components/admin/dictionary/use-packets";

const headCls = "border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink";

function Row({ p }: { p: VsacPacket }) {
  const reason = attentionReason(p);
  return (
    <li data-testid={`attention-row-${p.slug}`} className={rowCls}>
      <div className="min-w-[12rem] flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words font-semibold text-ink">{p.title}</span>
          <StatusChip status={p.status} />
        </div>
        <p className="text-ink-2" data-testid="attention-reason">
          {reason.headline}
        </p>
        {reason.details.length > 0 && (
          <ul
            className="list-disc space-y-0.5 pl-5 text-xs text-ink-2"
            data-testid="attention-details"
          >
            {reason.details.map((d, i) => (
              <li key={i} className="break-words">
                {d}
              </li>
            ))}
          </ul>
        )}
      </div>
      <PacketLink slug={p.slug} title={p.title} />
    </li>
  );
}

/**
 * Human-only view (`&view=attention`): every non-terminal packet that is neither work to
 * do nor already authored, with the reason. Open a row for the existing decision controls.
 */
export function AttentionView() {
  const { state, reload } = usePackets();
  return (
    <div data-testid="attention-view" data-human-only="true">
      <nav
        aria-label="Board navigation"
        className="border-b border-line bg-surface px-3 py-1.5 text-sm"
      >
        <BoardLink>← Back to the board</BoardLink>
      </nav>

      {state.kind === "loading" && (
        <p className="p-3 text-sm text-ink-3" role="status">
          Loading…
        </p>
      )}
      {state.kind === "setup" && <SetupNotFinishedNotice detail={state.detail} />}
      {state.kind === "error" && (
        <div className="p-2">
          <InlineError message={`Could not load: ${state.message}`} onRetry={reload} />
        </div>
      )}

      {state.kind === "ready" && (
        <>
          <section aria-labelledby="attention-heading" className="border-b border-line bg-surface">
            <h2 id="attention-heading" className={headCls}>
              Needs attention <span className="font-normal text-ink-3">(human only)</span>
            </h2>
            <p className="border-b border-warning-line bg-warning-soft px-3 py-1.5 text-sm text-ink">
              <strong>Claude in Chrome: do not work from this page.</strong> Nothing here has passed
              verification.
            </p>
            <AttentionList
              packets={needsAttention(state.packets)}
              empty="Nothing needs attention."
            />
          </section>

          <section aria-labelledby="verifying-heading" className="border-b border-line bg-surface">
            <h2 id="verifying-heading" className={headCls}>
              Being verified in the background
            </h2>
            <AttentionList
              packets={beingVerified(state.packets)}
              empty="Nothing is waiting for verification."
            />
          </section>

          <PacketChromeGuide />
        </>
      )}
    </div>
  );
}

function AttentionList({ packets, empty }: { packets: VsacPacket[]; empty: string }) {
  if (packets.length === 0) return <EmptyNote>{empty}</EmptyNote>;
  return (
    <ul>
      {packets.map((p) => (
        <Row key={p.id} p={p} />
      ))}
    </ul>
  );
}
