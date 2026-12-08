import {
  authored,
  authoredStatusLabel,
  beingVerified,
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
  btnNeutral,
} from "@/components/admin/dictionary/packet-ui";
import { usePackets } from "@/components/admin/dictionary/use-packets";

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
 * The line under a To-author title. A requirement brief has no codes on purpose (the author decides the content in VSAC),
 * so it says who needs the set instead of "0 codes".
 */
export function captionFor(p: VsacPacket): string {
  const req = requirementOf(p);
  if (req) {
    const who = req.consumer ? `Needed by ${req.consumer}` : "Needed by spehr";
    return `${who} · ${req.required ? "required" : "optional"}${p.code_system ? ` · likely ${p.code_system}` : ""}`;
  }
  return `${p.code_system ?? "code system not set"} · ${sizeLabel(p)}`;
}

/** For a requirement brief: the published VSAC set the Auto Terminologist found for it, if any. */
export function vsacFindingFor(p: VsacPacket): string | null {
  if (!requirementOf(p)) return null;
  const hit = p.reuse_candidates.find((c) => c.fit !== "not_a_fit" && c.oid);
  if (!hit) return null;
  return `Already in VSAC: ${hit.name} (${hit.oid}). Import it instead of authoring a new set.`;
}

function formatDay(iso: string | null): string {
  if (!iso) return "date not recorded";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "date not recorded" : d.toLocaleDateString();
}

/**
 * The whole Auto Terminologist page: exactly two lists and a quiet footer.
 *
 *  - To author: only packets that are ready AND passed background verification (`toAuthor`).
 *  - Authored: what has been entered in VSAC.
 * Nothing else is rendered here, so an agent reading the page cannot pick up anything
 * unverified. Failed, pending and undecided packets are reachable only through the footer link.
 */
export function AuthoringBoard() {
  const { state, reload } = usePackets();

  return (
    <div data-testid="authoring-board" className="space-y-6">
      {state.kind === "loading" && (
        <p className="text-sm text-slate-500" data-testid="board-loading" role="status">
          Loading…
        </p>
      )}
      {state.kind === "setup" && <SetupNotFinishedNotice detail={state.detail} />}
      {state.kind === "error" && (
        <div
          role="alert"
          data-testid="board-error"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>Could not load the board: {state.message}</span>
          <button type="button" className={btnNeutral} onClick={reload}>
            Try again
          </button>
        </div>
      )}

      {state.kind === "ready" && <BoardLists packets={state.packets} />}
    </div>
  );
}

export function BoardLists({ packets }: { packets: VsacPacket[] }) {
  const todo = toAuthor(packets);
  const done = authored(packets);
  const verifying = beingVerified(packets).length;
  const attention = needsAttention(packets).length;

  return (
    <>
      <section
        aria-labelledby="to-author-heading"
        data-testid="to-author"
        data-count={todo.length}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <h2 id="to-author-heading" className="text-lg font-semibold text-[#0c2340]">
          To author <span className="text-sm font-normal text-slate-500">({todo.length})</span>
        </h2>
        {todo.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600" data-testid="to-author-empty">
            Nothing to author right now.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {todo.map((p) => (
              <li
                key={p.id}
                data-testid={`to-author-row-${p.slug}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm"
              >
                <div className="min-w-[12rem] flex-1">
                  <div className="break-words font-semibold text-slate-900">
                    <PacketKindChip p={p} />
                    {p.title}
                  </div>
                  <RevisesLine p={p} />
                  <div className="text-xs text-slate-600" data-testid="row-caption">
                    {captionFor(p)}
                  </div>
                  {vsacFindingFor(p) && (
                    <div
                      className="text-xs font-medium text-emerald-800"
                      data-testid="row-vsac-finding"
                    >
                      {vsacFindingFor(p)}
                    </div>
                  )}
                </div>
                <PacketLink slug={p.slug} title={p.title} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="authored-heading"
        data-testid="authored"
        data-count={done.length}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <h2 id="authored-heading" className="text-lg font-semibold text-[#0c2340]">
          Authored <span className="text-sm font-normal text-slate-500">({done.length})</span>
        </h2>
        {done.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600" data-testid="authored-empty">
            Nothing has been authored yet.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {done.map((p) => (
              <li
                key={p.id}
                data-testid={`authored-row-${p.slug}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm"
              >
                <div className="min-w-[12rem] flex-1">
                  <div className="break-words font-semibold text-slate-900">
                    <PacketKindChip p={p} />
                    {p.title}
                  </div>
                  <RevisesLine p={p} />
                  <div className="text-xs text-slate-600">
                    {p.authored_by ?? "author not recorded"} · {formatDay(p.authored_at)}
                  </div>
                </div>
                <span
                  data-testid="authored-status"
                  className="rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                >
                  {authoredStatusLabel(p.status)}
                </span>
                <PacketLink slug={p.slug} title={p.title} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-slate-500" data-testid="board-footer">
        {verifying} being verified in the background ·{" "}
        {attention > 0 ? (
          <AttentionLink>{attention} need attention</AttentionLink>
        ) : (
          "0 need attention"
        )}
      </p>
    </>
  );
}
