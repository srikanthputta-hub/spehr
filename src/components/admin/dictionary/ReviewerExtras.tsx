import type { ReactNode } from "react";
import { formatWhen } from "@/components/admin/dictionary/packet-ui";
import { withAuthoredContent } from "@/lib/packet-content";
import {
  ENTRY_PURPOSE_FIELDS,
  UNVERIFIED_LABEL,
  codeNote,
  isQuestionDecided,
  ruleOf,
  ruleText,
  type VsacPacket,
} from "@/lib/vsac-packets";
import { Block, TextValue, td, th } from "./packet-parts";

/** Everything about a packet that is not part of the entry form. Rendered only inside a Reveal. */
export function ReviewerExtras({ p }: { p: VsacPacket }) {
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
        <dl className="grid gap-x-6 gap-y-1 text-sm text-ink-2 sm:grid-cols-2">
          {meta.map(([k, v]) => (
            <div key={k} className="flex gap-1">
              <dt className="font-semibold">{k}:</dt>
              <dd className="break-words">{v}</dd>
            </div>
          ))}
        </dl>
        {p.verification.warnings.length > 0 && (
          <div className="mt-2 text-xs text-ink-2">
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
          <div className="mt-2 text-xs text-ink-2">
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
          <p className="text-sm text-ink-3">None.</p>
        ) : (
          <ul className="space-y-1 text-sm text-ink-2">
            {p.excluded_codes.map((c, i) => (
              <li key={i} className="break-words">
                <span className="tabular-nums">{c.code ?? ""}</span> {c.display}: {c.reason}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={`Unverified codes (${p.unverified_codes.length})`} testId="reviewer-unverified">
        {p.unverified_codes.length === 0 ? (
          <p className="text-sm text-ink-3">None.</p>
        ) : (
          <ul className="space-y-1 text-sm text-ink-2">
            {p.unverified_codes.map((c, i) => (
              <li key={i} className="break-words">
                <span className="tabular-nums">{c.code ?? ""}</span> {c.display}: {c.note}{" "}
                <span className="font-semibold text-warning">({UNVERIFIED_LABEL})</span>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={`Reuse candidates (${p.reuse_candidates.length})`} testId="reviewer-reuse">
        {p.reuse_candidates.length === 0 ? (
          <p className="text-sm text-ink-3">None found.</p>
        ) : (
          <ul className="space-y-2 text-sm text-ink-2">
            {p.reuse_candidates.map((c, i) => (
              <li
                key={i}
                className="break-words border-b border-line pb-1.5 last:border-b-0 last:pb-0"
              >
                <span className="tabular-nums">{c.oid}</span> {c.name} (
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
          <p className="text-sm text-ink-3">None.</p>
        ) : (
          <ol className="space-y-2 text-sm text-ink-2">
            {p.clinical_questions.map((q) => (
              <li
                key={q.id}
                className="break-words border-b border-line pb-1.5 last:border-b-0 last:pb-0"
              >
                <p className="font-semibold">{q.question}</p>
                {isQuestionDecided(q) ? (
                  <p>
                    Decision: {q.decision}. Rationale: {q.rationale}. Decided by{" "}
                    {q.decided_by ?? "unknown"} on {formatWhen(q.decided_at)}.
                  </p>
                ) : (
                  <p className="font-semibold text-warning">Undecided.</p>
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
export function SpecReadOnly({ p: stored }: { p: VsacPacket }) {
  const p = withAuthoredContent(stored);
  return (
    <Block title="What was authored" testId="spec-readonly">
      <dl className="space-y-2 text-sm text-ink-2">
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
        <p className="mt-3 text-sm text-ink-2" data-testid="readonly-rule">
          <span className="font-semibold">Rule: </span>
          {ruleText(ruleOf(p)!)}
        </p>
      )}
      <h4 className="mt-3 text-sm font-semibold text-ink">Codes ({p.codes.length})</h4>
      {p.codes.length === 0 ? (
        <p className="text-sm text-ink-3">None listed.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse" data-testid="readonly-codes-table">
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
                  <td className={`${td} break-all tabular-nums text-ink`}>{c.code}</td>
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
