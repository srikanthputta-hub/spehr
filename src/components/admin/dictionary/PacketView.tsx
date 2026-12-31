import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import {
  ENTRY_PURPOSE_FIELDS,
  PacketApiError,
  UNVERIFIED_LABEL,
  attentionReason,
  authoredStatusLabel,
  buildEntrySteps,
  codeNote,
  entrySpecToMarkdown,
  getPacketBySlug,
  isQuestionDecided,
  packetMode,
  requirementOf,
  revisionOf,
  ruleCodeSystem,
  ruleOf,
  ruleText,
  expectedExpansionLines,
  withVsacSafeText,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { authoredContentOf, withAuthoredContent } from "@/lib/packet-content";
import {
  ENTRY_RULE_LINES,
  REQUIREMENT_PENDING_CONTENT_LINES,
  REQUIREMENT_RULE_LINES,
  intensionalRuleLines,
  revisionRuleLines,
} from "@/lib/vsac-chrome-guide";
import {
  AttentionLink,
  BoardLink,
  ContentSummary,
  CopyButton,
  PacketKindChip,
  SetupNotFinishedNotice,
  StatusChip,
  btnNeutral,
  formatWhen,
} from "@/components/admin/dictionary/packet-ui";
import { MarkAuthoredPanel } from "@/components/admin/dictionary/MarkAuthoredPanel";
import { PacketChromeGuide } from "@/components/admin/dictionary/PacketChromeGuide";
import { PacketHumanPanel } from "@/components/admin/dictionary/PacketHumanPanel";
import { PacketTimeline } from "@/components/admin/dictionary/PacketTimeline";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; packet: VsacPacket }
  | { kind: "notfound" }
  | { kind: "setup"; detail: string }
  | { kind: "error"; message: string };

const th =
  "whitespace-nowrap border-b border-slate-200 px-2 py-1.5 text-left text-xs font-semibold text-slate-600";
const td = "border-b border-slate-100 px-2 py-1.5 align-top text-sm text-slate-800 break-words";
const NOT_SET = <span className="text-slate-500 italic">(not set)</span>;

/**
 * One block per field. `data-field` is the stable machine name; the heading is the human
 * label. Every block has its own visible Copy button. Nothing is truncated or hover-only.
 */
function FieldSection({
  field,
  label,
  copy,
  copyLabel,
  copyWhat,
  children,
}: {
  field: string;
  label: string;
  copy: string;
  copyLabel?: string;
  copyWhat?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid={`field-${field}`}
      data-field={field}
      className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-sm font-semibold text-slate-900">
          {label}
        </h3>
        <CopyButton
          text={copy}
          what={copyWhat ?? label}
          label={copyLabel}
          testId={`copy-${field}`}
        />
      </div>
      {children}
    </section>
  );
}

function TextValue({ value }: { value: string | null | undefined }) {
  return value && value.trim() ? (
    <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{value}</p>
  ) : (
    <p className="text-sm">{NOT_SET}</p>
  );
}

/**
 * A collapsible section whose content is NOT in the DOM until it is opened, so a browser
 * agent reading the page never sees it unless someone expands it.
 */
function Reveal({
  testId,
  label,
  children,
}: {
  testId: string;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <section data-testid={testId} data-open={String(open)} className="space-y-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid={`${testId}-toggle`}
        className={btnNeutral}
      >
        {open ? `Hide ${label.toLowerCase()}` : label}
      </button>
      {open && (
        <div id={panelId} data-testid={`${testId}-content`} className="space-y-3">
          {children}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// To-author page: the entry spec, the numbered steps, Mark as authored. Nothing else.
// ---------------------------------------------------------------------------

export function EntryPage({ p: stored }: { p: VsacPacket }) {
  // What is shown and copied is what gets typed into VSAC: always VSAC-safe, even if the stored text is not.
  // A requirement brief's authored content is what gets entered (see packet-content.ts).
  const p = withVsacSafeText(withAuthoredContent(stored));
  const [showMarkdown, setShowMarkdown] = useState(false);
  const req = requirementOf(p);
  const content = authoredContentOf(p);
  const contentReady = content?.status === "authored";
  const steps = req && p.entry_checklist.length > 0 ? p.entry_checklist : buildEntrySteps(p);
  const markdown = entrySpecToMarkdown(p);
  const grouping = p.definition_type === "grouping";
  const rev = revisionOf(p);
  // An intensional packet whose rule the engine recorded is entered as a RULE, not as a code table.
  const rule = rev ? null : ruleOf(p);
  const ruleLines = req
    ? contentReady
      ? REQUIREMENT_RULE_LINES
      : REQUIREMENT_PENDING_CONTENT_LINES
    : rev
      ? revisionRuleLines(rev)
      : rule
        ? intensionalRuleLines()
        : ENTRY_RULE_LINES;
  const codesHeading = rev ? "Codes to add" : "Codes";

  return (
    <article
      aria-labelledby="packet-title"
      data-testid="packet-view"
      data-mode="to_author"
      data-kind={req ? "requirement" : rev ? "revision" : "new"}
      data-slug={p.slug}
      data-status={p.status}
      className="space-y-4"
    >
      <nav aria-label="Packet navigation" className="text-sm">
        <BoardLink>← Back to the board</BoardLink>
      </nav>

      <div
        role="note"
        data-testid="rule-box"
        className="rounded-xl border-2 border-sky-300 bg-sky-50 px-4 py-3 text-sm font-medium text-slate-900"
      >
        {ruleLines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>

      <h2 id="packet-title" className="break-words text-xl font-semibold text-navy-ink">
        <PacketKindChip p={p} />
        {p.title}
      </h2>

      <div className="flex flex-wrap gap-2" data-testid="packet-toolbar">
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
        {showMarkdown && (
          <CopyButton
            text={markdown}
            what="as Markdown"
            label="Copy Markdown"
            testId="copy-packet-markdown"
          />
        )}
      </div>
      {showMarkdown && (
        <pre
          id="packet-markdown-view"
          data-testid="packet-markdown"
          data-field="packet_markdown"
          tabIndex={0}
          aria-label="Entry spec as plain Markdown"
          className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-300 bg-white p-3 font-mono text-xs text-slate-900"
        >
          {markdown}
        </pre>
      )}

      <div className="space-y-3">
        <FieldSection
          field="title"
          label={rev ? "Existing value set to revise (do not create another)" : "Value set name"}
          copy={rev ? rev.name : p.title}
        >
          <p className="break-words text-sm font-medium text-slate-900">
            {rev ? rev.name : p.title}
          </p>
        </FieldSection>
        {rev && (
          <FieldSection field="revises_oid" label="OID of the value set to revise" copy={rev.oid}>
            <p className="break-all font-mono text-sm text-slate-900">{rev.oid}</p>
          </FieldSection>
        )}
        <FieldSection field="code_system" label="Code system" copy={p.code_system ?? ""}>
          <TextValue value={p.code_system} />
        </FieldSection>
        <FieldSection
          field="code_system_version"
          label="Code system version"
          copy={p.code_system_version ?? ""}
        >
          <TextValue value={p.code_system_version} />
        </FieldSection>
        {!rev && (
          <>
            <FieldSection
              field="definition_type"
              label="Definition type"
              copy={
                grouping && p.grouping_oids.length > 0
                  ? `${p.definition_type}: ${p.grouping_oids.join(", ")}`
                  : rule
                    ? "Intensional definition"
                    : p.definition_type
              }
            >
              <p className="text-sm font-medium text-slate-900">
                {rule ? "Intensional definition" : p.definition_type}
              </p>
              {grouping && (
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
            {ENTRY_PURPOSE_FIELDS.map(([key, , label]) => (
              <FieldSection
                key={key}
                field={`purpose.${key}`}
                label={label}
                copy={p.purpose[key] ?? ""}
              >
                <TextValue value={p.purpose[key]} />
              </FieldSection>
            ))}
          </>
        )}

        {req && (
          <FieldSection
            field="requirement"
            label="Why spehr needs it"
            copy={`${req.consumer}${req.purpose ? `: ${req.purpose}` : ""}`}
            copyLabel="Copy"
            copyWhat="the requirement"
          >
            <dl className="space-y-1 text-sm text-slate-900" data-testid="requirement-spec">
              <div>
                <dt className="inline font-semibold">Read by: </dt>
                <dd className="inline">{req.consumer || "spehr"}</dd>
              </div>
              {req.purpose && (
                <div>
                  <dt className="inline font-semibold">For: </dt>
                  <dd className="inline">{req.purpose}</dd>
                </div>
              )}
              <div>
                <dt className="inline font-semibold">Needed: </dt>
                <dd className="inline">{req.required ? "Required" : "Optional"}</dd>
              </div>
              {p.code_system && (
                <div>
                  <dt className="inline font-semibold">Likely vocabulary: </dt>
                  <dd className="inline">{p.code_system}</dd>
                </div>
              )}
            </dl>
            {content ? (
              <ContentSummary content={content} />
            ) : (
              <p className="mt-2 text-sm text-slate-700" data-testid="content-pending">
                The content is not listed yet: the Auto Terminologist authors it. Do not author this
                value set until the codes or the rule appear here.
              </p>
            )}
            {p.reuse_candidates.length > 0 && (
              <div className="mt-2 text-sm text-slate-700" data-testid="vsac-reference">
                <p className="font-semibold">
                  Published in VSAC by others (reference only; do not import these):
                </p>
                <ul className="list-disc pl-5">
                  {p.reuse_candidates.map((c) => (
                    <li key={c.oid} className="break-words">
                      {c.name} <span className="font-mono">{c.oid}</span>
                      {c.steward ? ` · ${c.steward}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </FieldSection>
        )}
        {(!req || contentReady) &&
          (rule ? (
            <FieldSection
              field="rule"
              label="Rule"
              copy={`${ruleText(rule)}`}
              copyLabel="Copy rule"
              copyWhat="the rule"
            >
              <dl className="space-y-1 text-sm text-slate-900" data-testid="rule-spec">
                <div>
                  <dt className="inline font-semibold">Code system: </dt>
                  <dd className="inline">{ruleCodeSystem(p.code_system)}</dd>
                </div>
                <div>
                  <dt className="inline font-semibold">Rule: </dt>
                  <dd className="inline break-words" data-testid="rule-text">
                    {ruleText(rule)}
                  </dd>
                </div>
                {rule.expansion_total !== null && (
                  <div>
                    <dt className="inline font-semibold">Concepts in the rule: </dt>
                    <dd className="inline">{rule.expansion_total}</dd>
                  </div>
                )}
                {expectedExpansionLines(rule).map((line) => (
                  <div key={line} data-testid="rule-expected">
                    <dt className="inline font-semibold">Expected in VSAC: </dt>
                    <dd className="inline">{line}</dd>
                  </div>
                ))}
              </dl>
            </FieldSection>
          ) : (
            <FieldSection
              field="codes"
              label={`${codesHeading} (${p.codes.length})`}
              copy={p.codes.map((c) => c.code).join("\n")}
              copyLabel="Copy all codes"
              copyWhat="codes, one per line"
            >
              {p.codes.length === 0 ? (
                <p className="text-sm italic text-slate-500">
                  {rev ? "No codes to add are listed." : "No codes listed."}
                </p>
              ) : (
                <>
                  <div className="relative overflow-x-auto">
                    <table
                      className="w-full table-auto border-collapse [&_:is(th,td):first-child]:pl-0 [&_:is(th,td):last-child]:pr-0 [&_td]:align-middle [&_tbody_tr:last-child_td]:border-b-0 [&_:is(th,td):last-child]:w-px"
                      data-testid="codes-table"
                    >
                      <caption className="sr-only">
                        {rev
                          ? "Codes to add to the existing value set in VSAC, exactly as listed"
                          : "Codes to enter into VSAC, exactly as listed"}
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
                            Type / note
                          </th>
                          <th scope="col" className={th}>
                            <span className="sr-only">Copy</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.codes.map((c, i) => (
                          <tr key={`${c.code}-${i}`} data-code={c.code}>
                            <td className={`${td} font-mono`}>{c.code}</td>
                            <td className={td}>{c.display}</td>
                            <td className={td}>{codeNote(c)}</td>
                            <td className={td}>
                              <CopyButton text={c.code} what={`code ${c.code}`} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </FieldSection>
          ))}

        <section
          aria-labelledby="entry-steps-heading"
          data-testid="field-entry_steps"
          data-field="entry_steps"
          className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 id="entry-steps-heading" className="text-sm font-semibold text-slate-900">
              Steps
            </h3>
            <CopyButton
              text={steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}
              what="steps"
              testId="copy-entry_steps"
            />
          </div>
          <ol
            className="list-decimal space-y-1 pl-7 text-sm text-slate-800"
            data-testid="entry-steps"
          >
            {steps.map((s, i) => (
              <li key={i} className="break-words">
                {s}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <MarkAuthoredPanel packet={p} />

      <Reveal testId="reviewer-details" label="Reviewer details">
        <PacketChromeGuide />
        <ReviewerExtras p={p} />
        <PacketTimeline packet={p} />
      </Reveal>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Everything that is not the entry spec. Only ever rendered inside a Reveal.
// ---------------------------------------------------------------------------

function Block({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      data-testid={testId}
      className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm"
    >
      <h3 id={id} className="mb-2 text-sm font-semibold text-slate-900">
        {title}
      </h3>
      {children}
    </section>
  );
}

function ReviewerExtras({ p }: { p: VsacPacket }) {
  const meta: Array<[string, ReactNode]> = [
    ["Slug", p.slug],
    ["Consumer", p.consumer ?? "not recorded"],
    ["Patients affected", p.patient_impact],
    ["Priority", p.priority],
    ["Source", p.source],
    ["Packet version", p.version],
    ["Verification", p.verification_status ?? "unknown (not set up)"],
    ["Verified at", formatWhen(p.verified_at)],
    ["Updated", formatWhen(p.updated_at)],
  ];
  if (p.consumer_ref.dependency_names && p.consumer_ref.dependency_names.length > 0) {
    meta.push(["Waiting dependencies", p.consumer_ref.dependency_names.join("; ")]);
  }
  if (p.consumer_ref.files && p.consumer_ref.files.length > 0) {
    meta.push(["Consumer files", p.consumer_ref.files.join("; ")]);
  }
  return (
    <>
      <Block title="Packet details" testId="reviewer-meta">
        <dl className="grid gap-x-6 gap-y-1 text-xs text-slate-700 sm:grid-cols-2">
          {meta.map(([k, v]) => (
            <div key={k} className="flex gap-1">
              <dt className="font-semibold">{k}:</dt>
              <dd className="break-words">{v}</dd>
            </div>
          ))}
        </dl>
        {p.verification.warnings.length > 0 && (
          <div className="mt-2 text-xs text-slate-700">
            <p className="font-semibold">Verification warnings</p>
            <ul className="list-disc pl-5">
              {p.verification.warnings.map((w, i) => (
                <li key={i} className="break-words">
                  {w}
                </li>
              ))}
            </ul>
          </div>
        )}
        {p.verification.checks.length > 0 && (
          <div className="mt-2 text-xs text-slate-700">
            <p className="font-semibold">Checks run in the background</p>
            <ul className="list-disc pl-5">
              {p.verification.checks.map((c, i) => (
                <li key={i} className="break-words">
                  {c.ok ? "Passed" : c.severity === "warning" ? "Warning" : "Failed"}: {c.name}
                  {c.detail ? ` (${c.detail})` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Block>

      <Block title={`Excluded codes (${p.excluded_codes.length})`} testId="reviewer-excluded">
        {p.excluded_codes.length === 0 ? (
          <p className="text-sm italic text-slate-500">None.</p>
        ) : (
          <ul className="space-y-1 text-sm text-slate-800">
            {p.excluded_codes.map((c, i) => (
              <li key={i} className="break-words">
                <span className="font-mono">{c.code ?? ""}</span> {c.display}: {c.reason}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={`Unverified codes (${p.unverified_codes.length})`} testId="reviewer-unverified">
        {p.unverified_codes.length === 0 ? (
          <p className="text-sm italic text-slate-500">None.</p>
        ) : (
          <ul className="space-y-1 text-sm text-slate-800">
            {p.unverified_codes.map((c, i) => (
              <li key={i} className="break-words">
                <span className="font-mono">{c.code ?? ""}</span> {c.display}: {c.note}{" "}
                <span className="font-semibold text-amber-800">({UNVERIFIED_LABEL})</span>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={`Reuse candidates (${p.reuse_candidates.length})`} testId="reviewer-reuse">
        {p.reuse_candidates.length === 0 ? (
          <p className="text-sm italic text-slate-500">None found.</p>
        ) : (
          <ul className="space-y-2 text-sm text-slate-800">
            {p.reuse_candidates.map((c, i) => (
              <li key={i} className="break-words rounded-md border border-slate-200 p-2">
                <span className="font-mono">{c.oid}</span> {c.name} (
                {c.steward ?? "steward not recorded"}; {c.code_system ?? "code system not recorded"}
                ; {c.expansion_size ?? "size not recorded"} codes). Fit: {c.fit}. {c.note}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block
        title={`Clinical questions and decisions (${p.clinical_questions.length})`}
        testId="reviewer-questions"
      >
        {p.clinical_questions.length === 0 ? (
          <p className="text-sm italic text-slate-500">None.</p>
        ) : (
          <ol className="space-y-2 text-sm text-slate-800">
            {p.clinical_questions.map((q) => (
              <li key={q.id} className="break-words rounded-md border border-slate-200 p-2">
                <p className="font-semibold">{q.question}</p>
                {isQuestionDecided(q) ? (
                  <p>
                    Decision: {q.decision}. Rationale: {q.rationale}. Decided by{" "}
                    {q.decided_by ?? "unknown"} on {formatWhen(q.decided_at)}.
                  </p>
                ) : (
                  <p className="font-semibold text-amber-800">Undecided.</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </Block>

      <Block title="Notes" testId="reviewer-notes">
        <TextValue value={p.notes} />
      </Block>
    </>
  );
}

/** The packet's authoring spec, read-only (no copy buttons, no steps). Only inside a Reveal. */
function SpecReadOnly({ p: stored }: { p: VsacPacket }) {
  const p = withAuthoredContent(stored);
  return (
    <Block title="What was authored" testId="spec-readonly">
      <dl className="space-y-2 text-sm text-slate-800">
        <div>
          <dt className="font-semibold">Value set name</dt>
          <dd className="break-words">{p.title}</dd>
        </div>
        <div>
          <dt className="font-semibold">Code system</dt>
          <dd className="break-words">
            {p.code_system ?? "not set"}
            {p.code_system_version ? `, ${p.code_system_version}` : ""}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Definition type</dt>
          <dd>
            {p.definition_type}
            {p.definition_type === "grouping" && p.grouping_oids.length > 0
              ? `: ${p.grouping_oids.join(", ")}`
              : ""}
          </dd>
        </div>
        {ENTRY_PURPOSE_FIELDS.map(([key, , label]) => (
          <div key={key}>
            <dt className="font-semibold">{label}</dt>
            <dd className="whitespace-pre-wrap break-words">{p.purpose[key] || "not set"}</dd>
          </div>
        ))}
      </dl>
      {ruleOf(p) && (
        <p className="mt-3 text-sm text-slate-800" data-testid="readonly-rule">
          <span className="font-semibold">Rule: </span>
          {ruleText(ruleOf(p)!)}
        </p>
      )}
      <h4 className="mt-3 text-sm font-semibold text-slate-900">Codes ({p.codes.length})</h4>
      {p.codes.length === 0 ? (
        <p className="text-sm italic text-slate-500">None listed.</p>
      ) : (
        <div className="relative overflow-x-auto">
          <table
            className="w-full min-w-[480px] table-auto border-collapse"
            data-testid="readonly-codes-table"
          >
            <caption className="sr-only">Codes in the packet</caption>
            <thead>
              <tr>
                <th scope="col" className={th}>
                  Code
                </th>
                <th scope="col" className={th}>
                  Display
                </th>
                <th scope="col" className={th}>
                  Type / note
                </th>
              </tr>
            </thead>
            <tbody>
              {p.codes.map((c, i) => (
                <tr key={`${c.code}-${i}`}>
                  <td className={`${td} font-mono`}>{c.code}</td>
                  <td className={td}>{c.display}</td>
                  <td className={td}>{codeNote(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------
// Human pages: authored, needs attention, closed. The decision controls live here and
// nowhere on the To-author page.
// ---------------------------------------------------------------------------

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
      className="space-y-4"
    >
      <nav aria-label="Packet navigation" className="text-sm">
        {mode === "attention" ? (
          <AttentionLink>← Back to needs attention</AttentionLink>
        ) : (
          <BoardLink>← Back to the board</BoardLink>
        )}
      </nav>

      <header className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-5">
        <h2 id="packet-title" className="break-words text-xl font-semibold text-navy-ink">
          <PacketKindChip p={p} />
          {p.title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={p.status} />
          {mode === "authored" && (
            <span className="text-xs text-slate-600" data-testid="authored-summary">
              {authoredStatusLabel(p.status)} · by {p.authored_by ?? "author not recorded"} ·{" "}
              {formatWhen(p.authored_at)}
            </span>
          )}
        </div>
        {reason && (
          <div data-testid="attention-reason-block" className="text-sm text-slate-800">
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
          <p className="text-sm text-slate-700">This packet is closed and cannot change.</p>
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

// ---------------------------------------------------------------------------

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

  const back = (
    <nav aria-label="Packet navigation" className="text-sm">
      <BoardLink>← Back to the board</BoardLink>
    </nav>
  );

  if (state.kind === "loading") {
    return (
      <div className="space-y-3" data-testid="packet-loading">
        {back}
        <p role="status" className="text-sm text-slate-500">
          Loading…
        </p>
      </div>
    );
  }
  if (state.kind === "setup") {
    return (
      <div className="space-y-3">
        {back}
        <SetupNotFinishedNotice detail={state.detail} />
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
          Could not load this item: {state.message}{" "}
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
