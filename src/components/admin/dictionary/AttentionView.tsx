import {
  attentionReason,
  beingVerified,
  needsAttention,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { PacketChromeGuide } from "@/components/admin/dictionary/PacketChromeGuide";
import {
  BoardLink,
  PacketLink,
  SetupNotFinishedNotice,
  StatusChip,
  btnNeutral,
} from "@/components/admin/dictionary/packet-ui";
import { usePackets } from "@/components/admin/dictionary/use-packets";

function Row({ p }: { p: VsacPacket }) {
  const reason = attentionReason(p);
  return (
    <li
      data-testid={`attention-row-${p.slug}`}
      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 text-sm"
    >
      <div className="min-w-[12rem] flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-words font-semibold text-slate-900">{p.title}</span>
          <StatusChip status={p.status} />
        </div>
        <p className="text-slate-800" data-testid="attention-reason">
          {reason.headline}
        </p>
        {reason.details.length > 0 && (
          <ul
            className="list-disc space-y-0.5 pl-5 text-xs text-slate-700"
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
    <div data-testid="attention-view" data-human-only="true" className="space-y-4">
      <nav aria-label="Board navigation" className="text-sm">
        <BoardLink>← Back to the board</BoardLink>
      </nav>

      {state.kind === "loading" && (
        <p className="text-sm text-slate-500" role="status">
          Loading…
        </p>
      )}
      {state.kind === "setup" && <SetupNotFinishedNotice detail={state.detail} />}
      {state.kind === "error" && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>Could not load: {state.message}</span>
          <button type="button" className={btnNeutral} onClick={reload}>
            Try again
          </button>
        </div>
      )}

      {state.kind === "ready" && (
        <>
          <section
            aria-labelledby="attention-heading"
            className="rounded-xl border-2 border-amber-300 bg-amber-50/40 px-4 pb-1 pt-4 md:px-5"
          >
            <h2 id="attention-heading" className="text-lg font-semibold text-slate-900">
              Needs attention{" "}
              <span className="text-sm font-normal text-slate-500">(human only)</span>
            </h2>
            <p className="mt-1 text-sm text-amber-900">
              <strong>Claude in Chrome: do not work from this page.</strong> Nothing here has passed
              verification.
            </p>
            <AttentionList
              packets={needsAttention(state.packets)}
              empty="Nothing needs attention."
            />
          </section>

          <section
            aria-labelledby="verifying-heading"
            className="rounded-xl border border-slate-200 bg-white px-4 pb-1 pt-4 shadow-sm md:px-5"
          >
            <h2 id="verifying-heading" className="text-base font-semibold text-slate-900">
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
  if (packets.length === 0) return <p className="pb-3 pt-2 text-[13px] text-slate-500">{empty}</p>;
  return (
    <ul className="mt-2 divide-y divide-slate-200">
      {packets.map((p) => (
        <Row key={p.id} p={p} />
      ))}
    </ul>
  );
}
