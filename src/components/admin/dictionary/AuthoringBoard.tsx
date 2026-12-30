import type { ReactNode } from "react";
import {
  authored,
  authoredStatusLabel,
  beingVerified,
  isFinishedStatus,
  needsAttention,
  requirementOf,
  toAuthor,
  type VsacPacket,
} from "@/lib/vsac-packets";
import {
  AttentionLink,
  PacketKindChip,
  PacketLink,
  RevisesLine,
  SetupNotFinishedNotice,
} from "@/components/admin/dictionary/packet-ui";
import { InlineError } from "@/components/common/InlineError";
import { authoredContentOf, contentCaption } from "@/lib/packet-content";
import {
  describeUseSpec,
  readUseSpec,
} from "../../../../supabase/functions/_shared/value-set-uses";
import { usePackets } from "@/components/admin/dictionary/use-packets";
import { useRetirements, useWireFindings } from "@/components/admin/dictionary/use-board-extras";
import { ToRetireList } from "@/components/admin/dictionary/ToRetireList";
import { ToWireList } from "@/components/admin/dictionary/ToWireList";
import {
  BoardSection,
  EmptyNote,
  ShowMore,
  SummaryTile,
  rowCls,
  useLimited,
} from "@/components/admin/dictionary/board-ui";
import { formatDate } from "@/lib/format";

/** "12 codes", "1 code", or "3 value sets" for a grouping. */
function sizeLabel(p: VsacPacket): string {
  if (p.definition_type === "grouping") {
    const n = p.grouping_oids.length;
    return `${n} value set${n === 1 ? "" : "s"}`;
  }
  const n = p.codes.length;
  return `${n} code${n === 1 ? "" : "s"}`;
}

/**
 * The line under a To-author title. A requirement brief says who needs the set and, once the Auto Terminologist has
 * authored it, what it holds (codes or the rule, the vocabulary, how many live records match).
 */
export function captionFor(p: VsacPacket): string {
  const req = requirementOf(p);
  if (req) {
    const who = req.consumer ? `Needed by ${req.consumer}` : "Needed by spehr";
    const c = authoredContentOf(p);
    if (c) return `${who} · ${req.required ? "required" : "optional"} · ${contentCaption(c)}`;
    return `${who} · ${req.required ? "required" : "optional"}${p.code_system ? ` · likely ${p.code_system}` : ""}`;
  }
  return `${p.code_system ?? "code system not set"} · ${sizeLabel(p)}`;
}

/** One plain line on a board row: what the requirement set will do for its consumer. */
function WhatItWillDo({ p }: { p: VsacPacket }) {
  const c = authoredContentOf(p);
  if (!c || !c.what_it_will_do) return null;
  return (
    <div className="text-xs text-ink-2" data-testid="row-what-it-does">
      {c.what_it_will_do}
    </div>
  );
}

/** "Will drive: chart chip "HF"" when the packet carries a valid use (a catalogue order), else null. Pure. */
export function willDriveFor(p: Pick<VsacPacket, "consumer_ref">): string | null {
  const { spec } = readUseSpec(p.consumer_ref);
  return spec ? `Will drive: ${describeUseSpec(spec)}` : null;
}

function WillDrive({ p }: { p: VsacPacket }) {
  const text = willDriveFor(p);
  if (!text) return null;
  return (
    <div className="text-xs text-ink-2" data-testid="row-will-drive">
      {text}
    </div>
  );
}

function formatDay(iso: string | null): string {
  if (!iso) return "date not recorded";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "date not recorded" : formatDate(d);
}

/**
 * The whole Auto Terminologist page: summary tiles, four cards and a quiet footer.
 *
 *  - To author: only packets that are ready AND passed background verification (`toAuthor`).
 *  - To retire: published value sets nobody uses, proposed for retirement.
 *  - To wire: what stands between a published value set and being used.
 *  - Authored packets: what has been entered in VSAC (the latest few; the rest behind "Show all").
 * Nothing else is rendered here, so an agent reading the page cannot pick up anything
 * unverified. Failed, pending and undecided packets are reachable only through the footer link.
 */
export function AuthoringBoard() {
  const { state, reload } = usePackets();
  const wire = useWireFindings();
  const retire = useRetirements();

  return (
    <div data-testid="authoring-board">
      {state.kind === "loading" && (
        <p className="p-3 text-sm text-ink-3" data-testid="board-loading" role="status">
          Loading…
        </p>
      )}
      {state.kind === "setup" && <SetupNotFinishedNotice detail={state.detail} />}
      {state.kind === "error" && (
        <div data-testid="board-error" className="p-2">
          <InlineError message={`Could not load the board: ${state.message}`} onRetry={reload} />
        </div>
      )}

      {state.kind === "ready" && (
        <BoardLists
          packets={state.packets}
          counts={{
            wire: wire.rows === null ? null : wire.rows.length,
            retire: retire.rows === null ? null : retire.rows.length,
          }}
          retire={
            <ToRetireList rows={retire.rows} error={retire.error} onChanged={retire.reload} />
          }
          wire={<ToWireList rows={wire.rows} error={wire.error} onChanged={wire.reload} />}
        />
      )}
    </div>
  );
}

export function BoardLists({
  packets,
  wire,
  retire,
  counts,
}: {
  packets: VsacPacket[];
  /** The "To wire" card. Omitted where only the packet lists are wanted. */
  wire?: ReactNode;
  /** The "To retire" card. Omitted where only the packet lists are wanted. */
  retire?: ReactNode;
  /** Counts for the summary tiles; a tile is shown only when its count is given. */
  counts?: { wire: number | null; retire: number | null };
}) {
  const todo = toAuthor(packets);
  const done = authored(packets);
  const verifying = beingVerified(packets).length;
  const attention = needsAttention(packets).length;
  const recent = useLimited(done, 8);
  const finished = done.filter((p) => isFinishedStatus(p.status)).length;

  return (
    <div>
      <div
        data-testid="board-summary"
        role="group"
        className="grid grid-cols-2 divide-x divide-line border-b border-line bg-surface md:grid-cols-4"
        aria-label="Board summary"
      >
        <SummaryTile
          targetId="to-author"
          label="To author"
          count={todo.length}
          hint={todo.length ? "Ready for the vs agent" : "Nothing waiting"}
        />
        {counts && (
          <SummaryTile
            targetId="to-retire"
            label="To retire"
            count={counts.retire}
            hint="Unused sets proposed"
          />
        )}
        {counts && (
          <SummaryTile
            targetId="to-wire"
            label="To wire"
            count={counts.wire}
            hint="Between a set and its use"
          />
        )}
        <SummaryTile
          targetId="authored"
          label="Authored packets"
          count={done.length}
          hint={`${finished} published, imported or bound; ${done.length - finished} still in VSAC`}
        />
      </div>

      <BoardSection
        id="to-author"
        testId="to-author"
        count={todo.length}
        title="To author"
        hint="Verified and ready: enter each exactly as listed in the VSAC Authoring Center."
      >
        {todo.length === 0 ? (
          <EmptyNote testId="to-author-empty">Nothing to author right now.</EmptyNote>
        ) : (
          <ul>
            {todo.map((p) => (
              <li key={p.id} data-testid={`to-author-row-${p.slug}`} className={rowCls}>
                <div className="min-w-[14rem] flex-1">
                  <div className="break-words font-semibold text-ink">
                    <PacketKindChip p={p} />
                    {p.title}
                  </div>
                  <RevisesLine p={p} />
                  <div className="text-xs text-ink-2" data-testid="row-caption">
                    {captionFor(p)}
                  </div>
                  <WhatItWillDo p={p} />
                  <WillDrive p={p} />
                </div>
                <PacketLink slug={p.slug} title={p.title} />
              </li>
            ))}
          </ul>
        )}
      </BoardSection>

      {retire}
      {wire}

      <BoardSection
        id="authored"
        testId="authored"
        count={done.length}
        title="Authored packets"
        hint="Authoring work entered in VSAC, newest first. A packet is not a library value set: several can update one set, and sets can be retired later."
        defaultOpen={done.length > 0 && done.length <= 8}
      >
        {done.length === 0 ? (
          <EmptyNote testId="authored-empty">Nothing has been authored yet.</EmptyNote>
        ) : (
          <>
            <ul>
              {recent.shown.map((p) => (
                <li key={p.id} data-testid={`authored-row-${p.slug}`} className={rowCls}>
                  <div className="min-w-[14rem] flex-1">
                    <div className="break-words font-semibold text-ink">
                      <PacketKindChip p={p} />
                      {p.title}
                    </div>
                    <RevisesLine p={p} />
                    <div className="text-xs text-ink-3">
                      {p.authored_by ?? "author not recorded"} · {formatDay(p.authored_at)}
                      {authoredContentOf(p) && (
                        <span data-testid="authored-content-caption">
                          {" "}
                          · {contentCaption(authoredContentOf(p)!)}
                        </span>
                      )}
                    </div>
                  </div>
                  <span data-testid="authored-status" className="text-xs text-ink-2">
                    {authoredStatusLabel(p.status)}
                  </span>
                  <PacketLink slug={p.slug} title={p.title} />
                </li>
              ))}
            </ul>
            <ShowMore
              hidden={recent.hidden}
              all={recent.all}
              toggle={recent.toggle}
              noun="authored sets"
            />
          </>
        )}
      </BoardSection>

      <p className="px-3 py-1.5 text-xs text-ink-3" data-testid="board-footer">
        {verifying} being verified in the background ·{" "}
        {attention > 0 ? (
          <AttentionLink>{attention} need attention</AttentionLink>
        ) : (
          "0 need attention"
        )}
      </p>
    </div>
  );
}
