import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import {
  PacketApiError,
  UNVERIFIED_LABEL,
  codeNote,
  codesToMarkdownTable,
  effectiveChecklist,
  excludedToMarkdownTable,
  getPacketBySlug,
  isQuestionDecided,
  packetToJson,
  packetToMarkdown,
  questionsToMarkdown,
  reuseToMarkdownTable,
  unverifiedToMarkdownTable,
  type VsacPacket,
} from "@/lib/vsac-packets";
import {
  CopyButton,
  InboxLink,
  MigrationMissingNotice,
  PriorityChip,
  StatusChip,
  btnNeutral,
  formatWhen,
} from "@/components/admin/dictionary/packet-ui";
import { PacketChromeGuide } from "@/components/admin/dictionary/PacketChromeGuide";
import { PacketHumanPanel } from "@/components/admin/dictionary/PacketHumanPanel";
import { PacketTimeline } from "@/components/admin/dictionary/PacketTimeline";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; packet: VsacPacket }
  | { kind: "notfound" }
  | { kind: "missing"; detail: string }
  | { kind: "error"; message: string };

/**
 * One section per field. `data-field` is the stable machine name (e.g.
 * "purpose.inclusion_criteria"); the heading is the human label. Every section
 * has its own visible Copy button. Nothing here is truncated or hover-only.
 */
function FieldSection({
  field,
  label,
  copy,
  extraActions,
  children,
}: {
  field: string;
  label: string;
  /** exact text the Copy button puts on the clipboard */
  copy: string;
  extraActions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid={`field-${field}`}
      data-field={field}
      className="rounded-lg border border-slate-200 bg-white p-4"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-sm font-semibold text-slate-900">
          {label}
        </h3>
        <div className="flex flex-wrap gap-2">
          {extraActions}
          <CopyButton text={copy} what={label} testId={`copy-${field}`} />
        </div>
      </div>
      {children}
    </section>
  );
}

const NOT_SET = <span className="text-slate-500 italic">(not set)</span>;

function TextValue({ value }: { value: string | null | undefined }) {
  return value && value.trim() ? (
    <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{value}</p>
  ) : (
    <p className="text-sm">{NOT_SET}</p>
  );
}

/** Table cells wrap; nothing is clipped, ellipsised or line-clamped. */
const th = "border-b border-slate-200 px-2 py-1.5 text-left text-xs font-semibold text-slate-600";
const td = "border-b border-slate-100 px-2 py-1.5 align-top text-sm text-slate-800 break-words";

function EmptyTable({ children }: { children: ReactNode }) {
  return <p className="text-sm text-slate-500 italic">{children}</p>;
}

export function PacketView({ slug }: { slug: string }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [showMarkdown, setShowMarkdown] = useState(false);

  const load = useCallback(async () => {
    try {
      const packet = await getPacketBySlug(slug);
      setState(packet ? { kind: "ready", packet } : { kind: "notfound" });
    } catch (e) {
      if (e instanceof PacketApiError && e.migrationMissing) {
        setState({ kind: "missing", detail: e.message });
      } else {
        setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    }
  }, [slug]);

  useEffect(() => {
    setState({ kind: "loading" });
    void load();
  }, [load]);

  const back = (
    <nav aria-label="Packet navigation" className="text-sm">
      <InboxLink>← Back to Steward Inbox</InboxLink>
    </nav>
  );

  if (state.kind === "loading") {
    return (
      <div className="space-y-3" data-testid="packet-loading">
        {back}
        <p role="status" className="text-sm text-slate-500">
          Loading packet “{slug}”…
        </p>
      </div>
    );
  }
  if (state.kind === "missing") {
    return (
      <div className="space-y-3">
        {back}
        <MigrationMissingNotice detail={state.detail} />
      </div>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="space-y-3">
        {back}
        <div
          role="alert"
          data-testid="packet-error"
          className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          Could not load packet “{slug}”: {state.message}{" "}
          <button type="button" className={btnNeutral} onClick={() => void load()}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (state.kind === "notfound") {
    return (
      <div className="space-y-3">
        {back}
        <div
          role="alert"
          data-testid="packet-notfound"
          className="rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-700"
        >
          No authoring packet has the slug “{slug}”. Go back to the Steward Inbox and pick one from
          the list.
        </div>
      </div>
    );
  }

  const p = state.packet;
  const { steps, generated } = effectiveChecklist(p);
  const markdown = packetToMarkdown(p);
  const openQuestions = p.clinical_questions.filter((q) => !isQuestionDecided(q)).length;

  return (
    <article
      aria-labelledby="packet-title"
      data-testid="packet-view"
      data-slug={p.slug}
      data-status={p.status}
      className="space-y-4"
    >
      {back}

      <header className="space-y-2 rounded-xl border border-slate-200 bg-white p-5">
        <h2
          id="packet-title"
          data-field="title"
          className="text-xl font-semibold text-[#0c2340] break-words"
        >
          {p.title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={p.status} />
          <PriorityChip priority={p.priority} />
          {openQuestions > 0 && (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              {openQuestions} open clinical question{openQuestions === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <dl
          className="grid gap-x-6 gap-y-1 text-xs text-slate-600 sm:grid-cols-2"
          data-testid="packet-meta"
        >
          <div className="flex gap-1">
            <dt className="font-semibold">Slug:</dt>
            <dd data-field="slug" className="break-all">
              {p.slug}
            </dd>
          </div>
          <div className="flex gap-1">
            <dt className="font-semibold">Consumer:</dt>
            <dd data-field="consumer" className="break-words">
              {p.consumer ?? "not recorded"}
            </dd>
          </div>
          <div className="flex gap-1">
            <dt className="font-semibold">Patients affected:</dt>
            <dd data-field="patient_impact">{p.patient_impact}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="font-semibold">Source:</dt>
            <dd>{p.source}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="font-semibold">Packet version:</dt>
            <dd data-field="version">{p.version}</dd>
          </div>
          <div className="flex gap-1">
            <dt className="font-semibold">Updated:</dt>
            <dd>{formatWhen(p.updated_at)}</dd>
          </div>
          {p.consumer_ref.dependency_names && p.consumer_ref.dependency_names.length > 0 && (
            <div className="flex gap-1 sm:col-span-2">
              <dt className="font-semibold">Waiting dependencies:</dt>
              <dd data-field="consumer_ref.dependency_names" className="break-words">
                {p.consumer_ref.dependency_names.join("; ")}
              </dd>
            </div>
          )}
          {p.consumer_ref.files && p.consumer_ref.files.length > 0 && (
            <div className="flex gap-1 sm:col-span-2">
              <dt className="font-semibold">Consumer files:</dt>
              <dd data-field="consumer_ref.files" className="break-all">
                {p.consumer_ref.files.join("; ")}
              </dd>
            </div>
          )}
        </dl>
      </header>

      <PacketChromeGuide slug={p.slug} />

      <section
        aria-label="Copy and view the whole packet"
        data-testid="packet-toolbar"
        className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
      >
        <div className="flex flex-wrap gap-2">
          <CopyButton
            text={markdown}
            what="packet as Markdown"
            label="Copy packet as Markdown"
            testId="copy-packet-markdown"
          />
          <CopyButton
            text={() => packetToJson(p)}
            what="packet as JSON"
            label="Copy as JSON"
            testId="copy-packet-json"
          />
          <button
            type="button"
            onClick={() => setShowMarkdown((v) => !v)}
            aria-expanded={showMarkdown}
            aria-controls="packet-markdown-view"
            data-testid="toggle-markdown-view"
            className={btnNeutral}
          >
            {showMarkdown ? "Hide plain Markdown view" : "Show plain Markdown view"}
          </button>
          <button type="button" onClick={() => void load()} className={btnNeutral}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            Reload packet
          </button>
        </div>
        {showMarkdown && (
          <pre
            id="packet-markdown-view"
            data-testid="packet-markdown"
            data-field="packet_markdown"
            tabIndex={0}
            aria-label="Whole packet as plain Markdown"
            className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-300 bg-white p-3 font-mono text-xs text-slate-900"
          >
            {markdown}
          </pre>
        )}
      </section>

      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          Sections below follow the order the VSAC Authoring Tool asks for things.
        </p>

        <FieldSection field="title" label="1. Value set name" copy={p.title}>
          <p className="break-words text-sm font-medium text-slate-900">{p.title}</p>
        </FieldSection>

        <FieldSection
          field="purpose.clinical_focus"
          label="2a. Purpose: clinical focus"
          copy={p.purpose.clinical_focus ?? ""}
        >
          <TextValue value={p.purpose.clinical_focus} />
        </FieldSection>
        <FieldSection
          field="purpose.data_element_scope"
          label="2b. Purpose: data element scope"
          copy={p.purpose.data_element_scope ?? ""}
        >
          <TextValue value={p.purpose.data_element_scope} />
        </FieldSection>
        <FieldSection
          field="purpose.inclusion_criteria"
          label="2c. Purpose: inclusion criteria"
          copy={p.purpose.inclusion_criteria ?? ""}
        >
          <TextValue value={p.purpose.inclusion_criteria} />
        </FieldSection>
        <FieldSection
          field="purpose.exclusion_criteria"
          label="2d. Purpose: exclusion criteria"
          copy={p.purpose.exclusion_criteria ?? ""}
        >
          <TextValue value={p.purpose.exclusion_criteria} />
        </FieldSection>

        <FieldSection field="code_system" label="3a. Code system" copy={p.code_system ?? ""}>
          <TextValue value={p.code_system} />
        </FieldSection>
        <FieldSection
          field="code_system_version"
          label="3b. Code system version"
          copy={p.code_system_version ?? ""}
        >
          <TextValue value={p.code_system_version} />
        </FieldSection>

        <FieldSection
          field="definition_type"
          label="4. Definition type"
          copy={
            p.definition_type === "grouping" && p.grouping_oids.length > 0
              ? `${p.definition_type}: ${p.grouping_oids.join(", ")}`
              : p.definition_type
          }
        >
          <p className="text-sm font-medium text-slate-900">{p.definition_type}</p>
          {p.definition_type === "grouping" && (
            <div data-field="grouping_oids" className="mt-1 text-sm text-slate-800">
              <span className="font-semibold">Member value sets (OIDs): </span>
              {p.grouping_oids.length > 0 ? (
                <span className="break-all">{p.grouping_oids.join(", ")}</span>
              ) : (
                NOT_SET
              )}
            </div>
          )}
        </FieldSection>

        <FieldSection
          field="codes"
          label={`5. Codes to enter (${p.codes.length})`}
          copy={codesToMarkdownTable(p.codes)}
          extraActions={
            p.codes.length > 0 ? (
              <CopyButton
                text={p.codes.map((c) => c.code).join("\n")}
                what="code values only, one per line"
                label="Copy codes only"
                testId="copy-codes-only"
              />
            ) : null
          }
        >
          {p.codes.length === 0 ? (
            <EmptyTable>No codes listed.</EmptyTable>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-auto border-collapse" data-testid="codes-table">
                <caption className="sr-only">Codes to enter into VSAC, exactly as listed</caption>
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Code
                    </th>
                    <th scope="col" className={th}>
                      Display
                    </th>
                    <th scope="col" className={th}>
                      Note
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {p.codes.map((c, i) => (
                    <tr
                      key={`${c.code}-${i}`}
                      data-code={c.code}
                      data-validated={String(c.validated)}
                    >
                      <td className={`${td} font-mono`}>{c.code}</td>
                      <td className={td}>{c.display}</td>
                      <td className={td}>{codeNote(c)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </FieldSection>

        <FieldSection
          field="excluded_codes"
          label={`6. Excluded codes: do NOT enter (${p.excluded_codes.length})`}
          copy={excludedToMarkdownTable(p.excluded_codes)}
        >
          {p.excluded_codes.length === 0 ? (
            <EmptyTable>No excluded codes.</EmptyTable>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-auto border-collapse" data-testid="excluded-table">
                <caption className="sr-only">
                  Codes that must not be entered, with the reason
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Code
                    </th>
                    <th scope="col" className={th}>
                      Display
                    </th>
                    <th scope="col" className={th}>
                      Reason excluded
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {p.excluded_codes.map((c, i) => (
                    <tr key={`${c.code ?? "x"}-${i}`} data-code={c.code ?? ""}>
                      <td className={`${td} font-mono`}>{c.code ?? ""}</td>
                      <td className={td}>{c.display}</td>
                      <td className={td}>{c.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </FieldSection>

        <FieldSection
          field="unverified_codes"
          label={`7. Unverified codes: ${UNVERIFIED_LABEL} (${p.unverified_codes.length})`}
          copy={unverifiedToMarkdownTable(p.unverified_codes)}
        >
          {p.unverified_codes.length === 0 ? (
            <EmptyTable>No unverified codes.</EmptyTable>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full table-auto border-collapse" data-testid="unverified-table">
                <caption className="sr-only">
                  Codes the engine could not verify. A human confirms each one inside VSAC.
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className={th}>
                      Code
                    </th>
                    <th scope="col" className={th}>
                      Display
                    </th>
                    <th scope="col" className={th}>
                      Note
                    </th>
                    <th scope="col" className={th}>
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {p.unverified_codes.map((c, i) => (
                    <tr key={`${c.code ?? "x"}-${i}`} data-code={c.code ?? ""}>
                      <td className={`${td} font-mono`}>{c.code ?? ""}</td>
                      <td className={td}>{c.display}</td>
                      <td className={td}>{c.note}</td>
                      <td className={`${td} font-semibold text-amber-800`}>{UNVERIFIED_LABEL}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </FieldSection>

        <FieldSection
          field="reuse_candidates"
          label={`8. Reuse candidates: check in VSAC before authoring (${p.reuse_candidates.length})`}
          copy={reuseToMarkdownTable(p.reuse_candidates)}
        >
          {p.reuse_candidates.length === 0 ? (
            <EmptyTable>No reuse candidates found.</EmptyTable>
          ) : (
            // Cards, not a 7-column table: every value stays visible and wraps on a phone.
            <ul className="space-y-2" data-testid="reuse-list">
              {p.reuse_candidates.map((c, i) => (
                <li
                  key={`${c.oid}-${i}`}
                  data-oid={c.oid}
                  className="rounded-md border border-slate-200 p-3"
                >
                  <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_1fr]">
                    <dt className="font-semibold text-slate-600">OID</dt>
                    <dd className="break-all font-mono text-slate-900">{c.oid}</dd>
                    <dt className="font-semibold text-slate-600">Name</dt>
                    <dd className="break-words text-slate-900">{c.name}</dd>
                    <dt className="font-semibold text-slate-600">Steward</dt>
                    <dd className="break-words text-slate-900">{c.steward ?? "not recorded"}</dd>
                    <dt className="font-semibold text-slate-600">Code system</dt>
                    <dd className="break-words text-slate-900">
                      {c.code_system ?? "not recorded"}
                    </dd>
                    <dt className="font-semibold text-slate-600">Expansion size</dt>
                    <dd className="text-slate-900">{c.expansion_size ?? "not recorded"}</dd>
                    <dt className="font-semibold text-slate-600">Fit</dt>
                    <dd className="break-words text-slate-900">{c.fit}</dd>
                    <dt className="font-semibold text-slate-600">Note</dt>
                    <dd className="break-words text-slate-900">{c.note}</dd>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </FieldSection>

        <FieldSection
          field="clinical_questions"
          label={`9. Clinical questions and recorded decisions (${p.clinical_questions.length})`}
          copy={questionsToMarkdown(p.clinical_questions)}
        >
          {p.clinical_questions.length === 0 ? (
            <EmptyTable>No clinical questions.</EmptyTable>
          ) : (
            <ol className="space-y-3" data-testid="questions-list">
              {p.clinical_questions.map((q) => {
                const decided = isQuestionDecided(q);
                return (
                  <li
                    key={q.id}
                    data-question-id={q.id}
                    data-decided={String(decided)}
                    className="rounded-md border border-slate-200 p-3 text-sm"
                  >
                    <p className="break-words font-semibold text-slate-900">{q.question}</p>
                    {q.options && q.options.length > 0 && (
                      <p className="mt-1 break-words text-slate-700">
                        <span className="font-semibold">Options: </span>
                        {q.options.join(" / ")}
                      </p>
                    )}
                    {decided ? (
                      <dl className="mt-1 space-y-0.5 text-slate-800">
                        <div>
                          <dt className="inline font-semibold">Decision: </dt>
                          <dd className="inline break-words">{q.decision}</dd>
                        </div>
                        <div>
                          <dt className="inline font-semibold">Rationale: </dt>
                          <dd className="inline break-words">{q.rationale}</dd>
                        </div>
                        <div className="text-xs text-slate-500">
                          Decided by {q.decided_by ?? "unknown"} on {formatWhen(q.decided_at)}
                        </div>
                      </dl>
                    ) : (
                      <p className="mt-1 font-semibold text-amber-800">
                        OPEN: stop and ask the human. Do not guess.
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </FieldSection>

        <FieldSection
          field="entry_checklist"
          label="10. VSAC entry checklist (in order)"
          copy={steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}
        >
          {generated && (
            <p className="mb-1 text-xs text-slate-500">
              No checklist is stored on this packet, so this one is generated from the fields above.
            </p>
          )}
          <ol
            className="list-decimal space-y-1 pl-5 text-sm text-slate-800"
            data-testid="entry-checklist"
          >
            {steps.map((s, i) => (
              <li key={i} className="break-words">
                {s}
              </li>
            ))}
          </ol>
        </FieldSection>

        <h3 className="pt-2 text-sm font-semibold text-slate-900">
          11. Result recorded after VSAC (filled in by the human)
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <FieldSection field="vsac_oid" label="VSAC OID" copy={p.vsac_oid ?? ""}>
            <p className="break-all font-mono text-sm text-slate-900">{p.vsac_oid ?? NOT_SET}</p>
          </FieldSection>
          <FieldSection field="vsac_version" label="VSAC version" copy={p.vsac_version ?? ""}>
            <TextValue value={p.vsac_version} />
          </FieldSection>
          <FieldSection field="vsac_steward" label="VSAC steward" copy={p.vsac_steward ?? ""}>
            <TextValue value={p.vsac_steward} />
          </FieldSection>
          <FieldSection field="authored_by" label="Authored by" copy={p.authored_by ?? ""}>
            <TextValue value={p.authored_by} />
          </FieldSection>
        </div>

        <FieldSection field="notes" label="Notes" copy={p.notes ?? ""}>
          <TextValue value={p.notes} />
        </FieldSection>
      </div>

      <PacketHumanPanel packet={p} onPacket={(next) => setState({ kind: "ready", packet: next })} />

      <PacketTimeline packet={p} />
    </article>
  );
}
