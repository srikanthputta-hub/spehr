/**
 * Rendered (server-side, no DOM) checks for the New / New version UI: the board chip, the OID a
 * revision revises, the rule box, the "Codes to add" heading and that Reviewer details stay out of
 * the DOM until expanded.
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

import { BoardLists } from "./AuthoringBoard";
import { EntryPage } from "./PacketView";
import { PacketKindChip } from "./packet-ui";
import { normalizePacket, type VsacPacket } from "@/lib/vsac-packets";
import { revisionPacket } from "@/lib/test-support/revision-packet";

const OID = "2.16.840.1.113883.3.9999.1";
const newOne = (over: Record<string, unknown> = {}) =>
  normalizePacket({
    ...(revisionPacket() as unknown as Record<string, unknown>),
    id: "33333333-3333-3333-3333-333333333333",
    slug: "asthma-33333333",
    title: "Asthma",
    consumer_ref: { dependency_names: [], dependency_ids: ["dep-1"], files: [] },
    ...over,
  });
const html = (n: ReactNode) => renderToStaticMarkup(<>{n}</>);

describe("PacketKindChip", () => {
  it("says New or New version", () => {
    expect(html(<PacketKindChip p={newOne()} />)).toMatch(/data-kind="new"[^>]*>New</);
    expect(html(<PacketKindChip p={revisionPacket()} />)).toMatch(
      /data-kind="revision"[^>]*>New version</,
    );
  });
});

describe("board rows", () => {
  const rev = revisionPacket();
  const fresh = newOne();
  const done = (p: VsacPacket): VsacPacket => ({
    ...p,
    status: "authoring_in_vsac",
    authored_by: "Claude in Chrome",
    authored_at: "2026-12-04T10:00:00Z",
  });

  it("To author: a chip next to the title, and a revision row shows the OID it revises", () => {
    const out = html(<BoardLists packets={[rev, fresh]} />);
    const row = (slug: string) => {
      const i = out.indexOf(`data-testid="to-author-row-${slug}"`);
      expect(i).toBeGreaterThan(-1);
      return out.slice(i, out.indexOf("</li>", i));
    };
    expect(row(rev.slug)).toMatch(/data-kind="revision"[^>]*>New version<\/span>GERD/);
    expect(row(rev.slug)).toContain(`data-testid="revises-oid"`);
    expect(row(rev.slug)).toContain(OID);
    expect(row(fresh.slug)).toMatch(/data-kind="new"[^>]*>New<\/span>Asthma/);
    expect(row(fresh.slug)).not.toContain("revises-oid");
  });

  it("Authored: the same chip and OID", () => {
    const out = html(<BoardLists packets={[done(rev), done(fresh)]} />);
    const i = out.indexOf(`data-testid="authored-row-${rev.slug}"`);
    const row = out.slice(i, out.indexOf("</li>", i));
    expect(row).toContain("New version");
    expect(row).toContain(OID);
    const j = out.indexOf(`data-testid="authored-row-${fresh.slug}"`);
    const row2 = out.slice(j, out.indexOf("</li>", j));
    expect(row2).toMatch(/>New<\/span>Asthma/);
    expect(row2).not.toContain("revises-oid");
  });
});

describe("item page", () => {
  it("a revision: four-line revision rule box, Codes to add, steps without 'create a new value set'", () => {
    const out = html(<EntryPage p={revisionPacket()} />);
    const box = out.slice(
      out.indexOf('data-testid="rule-box"'),
      out.indexOf("</div>", out.indexOf('data-testid="rule-box"')),
    );
    expect(box).toContain(
      `Do not create a new value set. Open GERD (${OID}) and create a new version.`,
    );
    expect(box).toContain("Add exactly the listed codes; keep every existing code.");
    expect(box).toContain("Save as a draft; do not submit or publish.");
    expect(box).toContain("Then click Mark as authored.");
    expect(box).not.toContain("Enter exactly what is listed.");
    expect(out).toContain("Codes to add (2)");
    expect(out).toContain('data-field="revises_oid"');
    expect(out).toContain('data-field="codes"');
    expect(out).toContain('data-testid="field-entry_steps"');
    const steps = out.slice(out.indexOf('data-testid="entry-steps"'));
    expect(steps.toLowerCase()).not.toContain("create a new value set");
    expect(steps).toContain("NEW VERSION");
    // purpose fields are not offered for a revision: nothing to retype
    expect(out).not.toContain('data-field="purpose.clinical_focus"');
    expect(out).not.toContain('data-field="definition_type"');
    expect(out).toMatch(/data-kind="revision"/);
  });

  it("a new value set: unchanged rule box, 'Codes' heading and purpose fields", () => {
    const out = html(<EntryPage p={newOne()} />);
    expect(out).toContain("Enter exactly what is listed.");
    expect(out).toContain("Do not add, remove or change any code.");
    expect(out).toContain("Codes (2)");
    expect(out).not.toContain("Codes to add");
    expect(out).toContain('data-field="purpose.clinical_focus"');
    expect(out).toContain('data-field="definition_type"');
    expect(out).not.toContain('data-field="revises_oid"');
    expect(out).toContain("create a new value set");
  });

  it("Reviewer details are not in the DOM until expanded (both kinds)", () => {
    for (const p of [revisionPacket(), newOne()]) {
      const out = html(<EntryPage p={p} />);
      expect(out).toContain('data-testid="reviewer-details"');
      expect(out).toContain('data-open="false"');
      expect(out).not.toContain('data-testid="reviewer-details-content"');
      expect(out).not.toContain("chrome-guide");
    }
  });
});

describe("item page for a packet defined by a rule", () => {
  const rulePacket = () =>
    newOne({
      title: "Hypertension",
      code_system: "SNOMED CT",
      code_system_version: "SNOMED CT International 20260701",
      definition_type: "intensional",
      codes: [],
      consumer_ref: {
        dependency_names: [],
        files: [],
        rule: {
          type: "descendant-or-self",
          code: "38341003",
          display: "Hypertension",
          expansion_total: 2105,
        },
      },
    });

  it("shows a four-line rule box, a Rule block and Intensional definition instead of a code table", () => {
    const out = html(<EntryPage p={rulePacket()} />);
    const box = out.slice(
      out.indexOf('data-testid="rule-box"'),
      out.indexOf("</div>", out.indexOf('data-testid="rule-box"')),
    );
    expect(box).toContain("Enter exactly what is listed.");
    expect(box).toContain(
      "Use the Intensional definition and the rule shown. Do not add individual codes.",
    );
    expect(box).toContain("Save the value set in VSAC as a draft. Do not submit or publish.");
    expect(box).toContain("Then click Mark as authored.");
    expect((box.match(/<p>/g) ?? []).length).toBe(4);
    expect(box).not.toContain("Do not add, remove or change any code.");
    expect(out).toContain('data-field="rule"');
    expect(out).toContain("descendants (including self) of 38341003 Hypertension");
    expect(out).toContain("SNOMEDCT");
    expect(out).toContain("Concepts in the rule: ");
    expect(out).toContain("Intensional definition");
    expect(out).not.toContain('data-field="codes"');
    expect(out).not.toContain('data-testid="codes-table"');
    expect(out).toContain("Add this rule: descendants (including self) of 38341003 Hypertension.");
    expect(out).toContain('data-field="purpose.clinical_focus"');
  });

  it("an intensional packet WITHOUT a rule keeps the code table page", () => {
    const out = html(
      <EntryPage p={newOne({ definition_type: "intensional", consumer_ref: { files: [] } })} />,
    );
    expect(out).toContain('data-field="codes"');
    expect(out).not.toContain('data-field="rule"');
    expect(out).toContain("Do not add, remove or change any code.");
  });
});
