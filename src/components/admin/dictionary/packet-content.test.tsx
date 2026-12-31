/**
 * Rendered (server-side, no DOM) checks for requirement briefs that carry authored content: the board row says what
 * the set holds and what it will do, the To-author page tells the vs agent to ENTER the listed content, and a brief
 * already with the vs agent shows the content attached to it.
 */
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => undefined, from: () => ({}) },
}));
vi.mock("./MarkAuthoredPanel", () => ({
  MarkAuthoredPanel: () => <section data-testid="mark-authored-stub" />,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...rest }: { children?: ReactNode }) => (
    <a {...(rest as object)}>{children}</a>
  ),
}));

import { BoardLists, captionFor } from "./AuthoringBoard";
import { EntryPage } from "./PacketView";
import { normalizePacket } from "@/lib/vsac-packets";
import { authoredContentOf, contentCaption, withAuthoredContent } from "@/lib/packet-content";
import { REQUIREMENT_PENDING_CONTENT_LINES, REQUIREMENT_RULE_LINES } from "@/lib/vsac-chrome-guide";
import {
  assembleContent,
  shapeLiveMatches,
} from "../../../../supabase/functions/_shared/requirement-content";
import { buildRequirementPacketRow } from "../../../../supabase/functions/_shared/requirement-packets";

const html = (n: ReactNode) => renderToStaticMarkup(<>{n}</>);
const esc = (s: string) => s.replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

const dep = {
  id: "8043a30d-26df-4e93-8b9e-9f3ac78f48e8",
  consumer: "Safety Alerts Engine · Drug-Allergy",
  consumer_file: "src/lib/safety-alerts-engine.ts",
  value_set_name: "Cephalosporin Allergens",
  lookup_mode: "allergen",
  required: false,
  purpose: "cephalosporin",
};

const content = assembleContent(
  {
    name: dep.value_set_name,
    consumer: dep.consumer,
    purpose: dep.purpose,
    lookup_mode: dep.lookup_mode,
    vocabulary_hint: "SNOMED CT",
    required: false,
  },
  {
    vocabulary: "SNOMED CT",
    kind: "substance",
    definition: "extensional",
    rule: null,
    codes: [
      { code: "372565000", display: "Cefazolin" },
      { code: "387511008", display: "Ceftriaxone" },
    ],
    excluded: [],
    roots: [{ code: "373262009", display: "Cephalosporin", term: "cephalosporin" }],
    live: shapeLiveMatches({ "allergies.substance_snomed": { "387511008": 3 } }, [
      "372565000",
      "387511008",
    ]),
    rationale: [],
    code_system_version: "SNOMED CT International 20260701",
  },
  "2026-12-15T10:00:00.000Z",
);

const ready = (withContent: boolean) => {
  const row = buildRequirementPacketRow(dep, withContent ? content : null);
  return normalizePacket({
    ...row,
    id: "p1",
    status: "ready_to_author",
    verification_status: "passed",
  } as never);
};

describe("board rows of a requirement with content", () => {
  it("the caption says what the set holds and how much live data it matches", () => {
    expect(contentCaption(content)).toBe(
      "2 SNOMED CT codes · 3 live records (3 in allergies) match",
    );
    expect(captionFor(ready(true))).toBe(
      "Needed by Safety Alerts Engine · Drug-Allergy · optional · 2 SNOMED CT codes · 3 live records (3 in allergies) match",
    );
  });

  it("To author shows one plain line on what it will do", () => {
    const out = html(<BoardLists packets={[ready(true)]} />);
    expect(out).toContain('data-testid="row-what-it-does"');
    expect(out).toContain(esc(content.what_it_will_do));
  });

  it("a brief already with the vs agent shows its attached content in Authored", () => {
    const row = buildRequirementPacketRow(dep);
    const p = normalizePacket({
      ...row,
      id: "p2",
      status: "authoring_in_vsac",
      verification_status: "pending",
      authored_by: "Claude in Chrome",
      consumer_ref: { ...row.consumer_ref, authored_content: content },
    } as never);
    expect(authoredContentOf(p)?.codes).toHaveLength(2);
    const out = html(<BoardLists packets={[p]} />);
    expect(out).toContain('data-testid="authored-content-caption"');
    // its columns hold no codes (they could not be edited): the page shows the attached ones
    const shown = withAuthoredContent(p);
    expect(shown.codes.map((c) => c.code)).toEqual(["372565000", "387511008"]);
    expect(shown.code_system).toBe("SNOMED CT");
  });
});

describe("the To-author page", () => {
  it("tells the vs agent to enter the listed content and lists the codes", () => {
    const out = html(<EntryPage p={ready(true)} />);
    expect(out).toContain(esc(REQUIREMENT_RULE_LINES[0]));
    expect(out).toContain('data-testid="content-summary"');
    expect(out).toContain('data-testid="codes-table"');
    expect(out).toContain('data-code="387511008"');
    expect(out).not.toContain("decide the content");
  });

  it("a brief without content says to wait, and lists no codes", () => {
    const out = html(<EntryPage p={ready(false)} />);
    expect(out).toContain(esc(REQUIREMENT_PENDING_CONTENT_LINES[0]));
    expect(out).toContain('data-testid="content-pending"');
    expect(out).not.toContain('data-testid="codes-table"');
  });

  it("the rule lines never ask the vs agent to decide the content", () => {
    expect(REQUIREMENT_RULE_LINES.join(" ")).toMatch(/enter exactly what is listed/);
    expect(REQUIREMENT_RULE_LINES.join(" ")).not.toMatch(/yours to decide/);
  });
});
