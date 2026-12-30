import { useState } from "react";
import { authoredContentOf, withAuthoredContent } from "@/lib/packet-content";
import {
  ENTRY_RULE_LINES,
  REQUIREMENT_PENDING_CONTENT_LINES,
  REQUIREMENT_RULE_LINES,
  intensionalRuleLines,
  revisionRuleLines,
} from "@/lib/vsac-chrome-guide";
import {
  ENTRY_PURPOSE_FIELDS,
  buildEntrySteps,
  codeNote,
  entrySpecToMarkdown,
  expectedExpansionLines,
  requirementOf,
  revisionOf,
  ruleCodeSystem,
  ruleOf,
  ruleText,
  withVsacSafeText,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { MarkAuthoredPanel } from "./MarkAuthoredPanel";
import { PacketChromeGuide } from "./PacketChromeGuide";
import { FieldRow, NOT_SET, PacketNav, Reveal, TextValue, td, th } from "./packet-parts";
import { ContentSummary, CopyButton, PacketKindChip, btnNeutral } from "./packet-ui";
import { PacketTimeline } from "./PacketTimeline";
import { ReviewerExtras } from "./ReviewerExtras";

/**
 * The page a value set is authored from: the entry form as it must be typed into VSAC, the steps, and Mark as
 * authored. Everything else is behind Reviewer details, so that an agent reading the page sees only the form.
 */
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
    >
      <PacketNav />

      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line bg-surface px-3 py-2">
        <h2 id="packet-title" className="min-w-0 break-words text-lg font-semibold text-ink">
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
      </header>
      <div
        role="note"
        data-testid="rule-box"
        className="border-b border-info-line bg-info-soft px-3 py-1.5 text-sm font-semibold text-ink"
      >
        {ruleLines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {showMarkdown && (
        <pre
          id="packet-markdown-view"
          data-testid="packet-markdown"
          data-field="packet_markdown"
          tabIndex={0}
          aria-label="Entry spec as plain Markdown"
          className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words border-b border-line bg-surface-2 p-3 font-mono text-xs text-ink"
        >
          {markdown}
        </pre>
      )}

      <div className="bg-surface">
        <FieldRow
          field="title"
          label={rev ? "Existing value set to revise (do not create another)" : "Value set name"}
          copy={rev ? rev.name : p.title}
        >
          <p className="break-words text-sm text-ink">{rev ? rev.name : p.title}</p>
        </FieldRow>
        {rev && (
          <FieldRow field="revises_oid" label="OID of the value set to revise" copy={rev.oid}>
            <p className="break-all text-sm text-ink">{rev.oid}</p>
          </FieldRow>
        )}
        <FieldRow field="code_system" label="Code system" copy={p.code_system ?? ""}>
          <TextValue value={p.code_system} />
        </FieldRow>
        <FieldRow
          field="code_system_version"
          label="Code system version"
          copy={p.code_system_version ?? ""}
        >
          <TextValue value={p.code_system_version} />
        </FieldRow>
        {!rev && (
          <>
            <FieldRow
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
              <p className="text-sm text-ink">
                {rule ? "Intensional definition" : p.definition_type}
              </p>
              {grouping && (
                <div data-field="grouping_oids" className="mt-1 text-sm text-ink-2">
                  <span className="font-semibold">Member value sets (OIDs): </span>
                  {p.grouping_oids.length > 0 ? (
                    <span className="break-all">{p.grouping_oids.join(", ")}</span>
                  ) : (
                    NOT_SET
                  )}
                </div>
              )}
            </FieldRow>
            {ENTRY_PURPOSE_FIELDS.map(([key, , label]) => (
              <FieldRow
                key={key}
                field={`purpose.${key}`}
                label={label}
                copy={p.purpose[key] ?? ""}
              >
                <TextValue value={p.purpose[key]} />
              </FieldRow>
            ))}
          </>
        )}

        {req && (
          <FieldRow
            field="requirement"
            label="Why spehr needs it"
            copy={`${req.consumer}${req.purpose ? `: ${req.purpose}` : ""}`}
            copyLabel="Copy"
            copyWhat="the requirement"
          >
            <dl className="space-y-1 text-sm text-ink" data-testid="requirement-spec">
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
              <p className="mt-2 text-sm text-ink-2" data-testid="content-pending">
                The content is not listed yet: the Auto Terminologist authors it. Do not author this
                value set until the codes or the rule appear here.
              </p>
            )}
            {p.reuse_candidates.length > 0 && (
              <div className="mt-2 text-sm text-ink-2" data-testid="vsac-reference">
                <p className="font-semibold">
                  Published in VSAC by others (reference only; do not import these):
                </p>
                <ul className="list-disc pl-5">
                  {p.reuse_candidates.map((c) => (
                    <li key={c.oid} className="break-words">
                      {c.name} <span className="tabular-nums">{c.oid}</span>
                      {c.steward ? ` · ${c.steward}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </FieldRow>
        )}
        {(!req || contentReady) &&
          (rule ? (
            <FieldRow
              field="rule"
              label="Rule"
              copy={`${ruleText(rule)}`}
              copyLabel="Copy rule"
              copyWhat="the rule"
            >
              <dl className="space-y-1 text-sm text-ink" data-testid="rule-spec">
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
            </FieldRow>
          ) : (
            <FieldRow
              field="codes"
              label={`${codesHeading} (${p.codes.length})`}
              copy={p.codes.map((c) => c.code).join("\n")}
              copyLabel="Copy all codes"
              copyWhat="codes, one per line"
            >
              {p.codes.length === 0 ? (
                <p className="text-sm text-ink-3">
                  {rev ? "No codes to add are listed." : "No codes listed."}
                </p>
              ) : (
                <div className="overflow-x-auto border border-line">
                  <table className="w-full border-collapse" data-testid="codes-table">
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
                          <td className={`${td} break-all tabular-nums text-ink`}>{c.code}</td>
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
              )}
            </FieldRow>
          ))}

        <FieldRow
          field="entry_steps"
          label="Steps"
          copy={steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}
          copyWhat="steps"
        >
          <ol className="list-decimal space-y-0.5 pl-5 text-sm text-ink" data-testid="entry-steps">
            {steps.map((s, i) => (
              <li key={i} className="break-words">
                {s}
              </li>
            ))}
          </ol>
        </FieldRow>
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
