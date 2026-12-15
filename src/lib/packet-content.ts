/**
 * The content the Auto Terminologist authored for a requirement brief, as the board and the packet page show it.
 * Pure helpers over `consumer_ref.authored_content` (written by supabase/functions/_shared/requirement-packets.ts).
 */
import {
  liveMatchText,
  type AuthoredContent,
} from "../../supabase/functions/_shared/requirement-content";
import {
  requirementOf,
  type PacketCode,
  type PacketRule,
  type VsacPacket,
} from "@/lib/vsac-packets";

export type { AuthoredContent };

/** The authored content of a requirement brief, or null (not a brief, or nothing authored yet). */
export function authoredContentOf(p: Pick<VsacPacket, "consumer_ref">): AuthoredContent | null {
  return requirementOf(p) ? (p.consumer_ref.authored_content ?? null) : null;
}

/** "23 SNOMED CT codes" or "rule: descendants of 373262009 Cephalosporin (40 concepts)". */
export function contentSizeText(c: AuthoredContent): string {
  if (c.definition === "intensional" && c.rule)
    return `rule: descendants of ${c.rule.code} ${c.rule.display}${c.rule.expansion_total ? ` (${c.rule.expansion_total} concepts)` : ""}`;
  return `${c.codes.length} ${c.vocabulary} code${c.codes.length === 1 ? "" : "s"}`;
}

/** One line for a board row: size · vocabulary · live matches, or the hold. */
export function contentCaption(c: AuthoredContent): string {
  if (c.status === "held") return `Held for a person: ${c.hold_reason ?? "no reason recorded"}`;
  const size = contentSizeText(c);
  return `${size}${size.includes(c.vocabulary) ? "" : ` · ${c.vocabulary}`} · ${liveMatchText(c.live)} match`;
}

/**
 * The packet as it should be ENTERED: a brief already with the vs agent has its content only in consumer_ref (its
 * columns could no longer be edited), so the codes, rule and code system are taken from there for display.
 */
export function withAuthoredContent(p: VsacPacket): VsacPacket {
  const c = authoredContentOf(p);
  if (!c || c.status !== "authored") return p;
  const hasColumns = p.codes.length > 0 || !!p.consumer_ref.rule;
  if (hasColumns) return p;
  const codes: PacketCode[] =
    c.definition === "extensional"
      ? c.codes.map((x) => ({
          code: x.code,
          display: x.display,
          tty: x.tty ?? null,
          level: null,
          note: null,
          validated: true,
        }))
      : [];
  return {
    ...p,
    code_system: c.vocabulary,
    code_system_version: c.code_system_version ?? p.code_system_version,
    definition_type: c.definition,
    codes,
    excluded_codes: c.excluded.map((x) => ({ code: x.code, display: x.display, reason: x.reason })),
    purpose: { ...p.purpose, ...c.purpose },
    consumer_ref: {
      ...p.consumer_ref,
      ...(c.rule ? { rule: toPacketRule(c.rule) } : {}),
    },
  };
}

function toPacketRule(r: NonNullable<AuthoredContent["rule"]>): PacketRule {
  return {
    type: "descendant-or-self",
    code: r.code,
    display: r.display,
    expansion_total: r.expansion_total,
  };
}
