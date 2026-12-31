/**
 * Item-page defence: even when STORED packet text carries a character VSAC rejects (a middle dot,
 * a curly quote, a hyphen in a name), what the page shows, copies, and puts in the Markdown and
 * the entry steps is VSAC-safe, so the browser agent can type it as shown.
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

import { EntryPage } from "./PacketView";
import {
  buildEntrySteps,
  entrySpecToMarkdown,
  normalizePacket,
  withVsacSafeText,
} from "@/lib/vsac-packets";
import { isVsacSafe } from "../../../../supabase/functions/_shared/vsac-safe-text";
import { revisionPacket } from "@/lib/test-support/revision-packet";

// en dash, em dash, curly quotes, ellipsis, non-breaking space, e-acute
const UNSAFE = new RegExp("[\\u2013\\u2014\\u201C\\u201D\\u2026\\u00A0\\u00E9]");
const DOT_FOCUS =
  'Concepts for "Condition coverage for "Hypertension"" flagged by Auto Terminologist · Proactive Sweep.';
const stored = (over: Record<string, unknown> = {}) =>
  normalizePacket({
    id: "33333333-3333-3333-3333-333333333333",
    slug: "hypertension-33333333",
    status: "ready_to_author",
    verification_status: "passed",
    title: "High-Acuity · ED Presentations",
    consumer_ref: { dependency_names: [], files: [] },
    purpose: {
      clinical_focus: DOT_FOCUS,
      data_element_scope: "Diagnosis Active",
      inclusion_criteria: "Includes café “concepts” …",
      exclusion_criteria: "Excludes inactive — retired concepts.",
    },
    code_system: "SNOMED CT",
    code_system_version: "SNOMED CT International 20260701",
    definition_type: "extensional",
    codes: [{ code: "38341003", display: "Hypertensive disorder", validated: true }],
    ...over,
  });

describe("withVsacSafeText", () => {
  it("makes the title and the four purpose fields safe, and leaves codes and the rest alone", () => {
    const p = stored();
    expect(isVsacSafe(p.title)).toBe(false); // the stored text really is unsafe
    const safe = withVsacSafeText(p);
    expect(safe.title).toBe("High Acuity, ED Presentations"); // a name also loses its hyphen
    expect(safe.purpose.clinical_focus).toBe(
      'Concepts for "Condition coverage for Hypertension" flagged by Auto Terminologist, Proactive Sweep.',
    );
    expect(safe.purpose.data_element_scope).toBe("Diagnosis Active");
    expect(safe.purpose.inclusion_criteria).toBe('Includes cafe "concepts" ...');
    expect(safe.purpose.exclusion_criteria).toBe("Excludes inactive - retired concepts.");
    expect(safe.codes).toEqual(p.codes);
    expect(safe.slug).toBe(p.slug);
  });

  it("a revision keeps the hyphen of the existing set it opens (a lookup, not a typed name)", () => {
    const p = revisionPacket({ title: "Type-2 – GERD" });
    expect(withVsacSafeText(p).title).toBe("Type-2 - GERD");
  });
});

describe("entry steps and Markdown for a packet with unsafe stored text", () => {
  it("every step and the whole Markdown are VSAC-safe", () => {
    const p = stored();
    const steps = buildEntrySteps(p);
    expect(steps).toContain('Name it exactly "High Acuity, ED Presentations".');
    for (const s of steps) expect(isVsacSafe(s)).toBe(true);
    const md = entrySpecToMarkdown(p);
    expect(md).toContain("# VSAC value set to enter: High Acuity, ED Presentations");
    expect(md).toContain("### Clinical focus\nConcepts for");
    expect(md).not.toContain("·");
    // the markdown also carries the engine's fixed headings, which are plain ASCII
    expect(md).not.toMatch(UNSAFE);
  });

  it("text that is already safe is unchanged", () => {
    const p = stored({
      title: "Hypertension",
      purpose: {
        clinical_focus: "SNOMED CT concept for hypertension.",
        data_element_scope: "Diagnosis, Active",
        inclusion_criteria: "Includes SNOMED CT concept 38341003 (Hypertensive disorder).",
        exclusion_criteria: "Excludes inactive and retired concepts.",
      },
    });
    expect(withVsacSafeText(p)).toEqual(p);
    expect(buildEntrySteps(p)).toContain('Name it exactly "Hypertension".');
  });
});

describe("EntryPage (the item page)", () => {
  it("renders, copies and serialises sanitised title and purpose blocks", () => {
    const html = renderToStaticMarkup(<EntryPage p={stored()} />);
    expect(html).not.toContain("·");
    expect(html).not.toMatch(UNSAFE);
    expect(html).toContain("High Acuity, ED Presentations");
    expect(html).toContain("Concepts for");
    expect(html).toContain("Auto Terminologist, Proactive Sweep");
    expect(html).toContain("Diagnosis Active");
  });
});

describe('value set NAME rules (VSAC rejects + * ? : - | ! " ; % in a name, not in the purpose fields)', () => {
  const RAW = 'Chest pain: acute-onset | 100% (finding); Q+A * what?! "x"';
  const NAME = "Chest pain acute onset 100 (finding) Q A what x";
  const named = () =>
    stored({
      title: RAW,
      purpose: {
        clinical_focus: "Findings: acute-onset chest pain; 100% of cases | see note!",
        data_element_scope: "Diagnosis, Active",
        inclusion_criteria: "Includes SNOMED CT concept 29857009 (Chest pain), low-grade included.",
        exclusion_criteria: "Excludes inactive and retired concepts.",
      },
    });

  it("the name the page shows, the steps and the Markdown are stripped of exactly those characters", () => {
    const p = named();
    expect(withVsacSafeText(p).title).toBe(NAME);
    expect(buildEntrySteps(p)).toContain(`Name it exactly "${NAME}".`);
    const md = entrySpecToMarkdown(p);
    expect(md).toContain(`# VSAC value set to enter: ${NAME}`);
    expect(md).toContain(`## 1. Value set name\n${NAME}\n`);
    const html = renderToStaticMarkup(<EntryPage p={p} />);
    expect(html).toContain(NAME);
    expect(html).not.toContain("acute-onset | 100%");
  });

  it("the stored title is unchanged", () => {
    const p = named();
    withVsacSafeText(p);
    buildEntrySteps(p);
    entrySpecToMarkdown(p);
    expect(p.title).toBe(RAW);
  });

  it("the purpose fields keep the hyphen, colon, percent and pipe VSAC accepts there", () => {
    const safe = withVsacSafeText(named());
    expect(safe.purpose.clinical_focus).toBe(
      "Findings: acute-onset chest pain; 100% of cases | see note!",
    );
    expect(safe.purpose.inclusion_criteria).toContain("low-grade");
  });

  it("a revision's existing value set name is a lookup and keeps its hyphen and colon", () => {
    const p = revisionPacket({ title: "Type-2: GERD" });
    expect(withVsacSafeText(p).title).toBe("Type-2: GERD");
  });
});
