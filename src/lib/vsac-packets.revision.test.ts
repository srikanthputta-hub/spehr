/**
 * Packets that are a NEW VERSION of an existing value set (consumer_ref.revises):
 * how they are recognised and what the entry steps / Markdown tell the author.
 */
import { describe, expect, it, vi } from "vitest";
import {
  buildEntrySteps,
  entrySpecToMarkdown,
  normalizePacket,
  packetKind,
  revisionOf,
  type VsacPacket,
} from "./vsac-packets";
import { ENTRY_RULE_LINES, revisionRuleLines } from "./vsac-chrome-guide";
import { revisionPacket } from "./test-support/revision-packet";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => undefined, from: () => ({}) },
}));

const OID = "2.16.840.1.113883.3.9999.1";

const newPacket = () => revisionPacket({ consumer_ref: { dependency_names: [], files: [] } });

describe("packetKind / revisionOf", () => {
  it("is 'revision' only when consumer_ref.revises.oid is a non-empty string", () => {
    expect(packetKind(revisionPacket())).toBe("revision");
    expect(packetKind(newPacket())).toBe("new");
    for (const revises of [
      null,
      "x",
      {},
      { oid: "" },
      { oid: "   " },
      { oid: 5 },
      { name: "GERD" },
    ]) {
      expect(packetKind(revisionPacket({ consumer_ref: { revises } }))).toBe("new");
    }
  });

  it("works on a bare consumer_ref and survives a missing one", () => {
    expect(
      packetKind({
        consumer_ref: { revises: { oid: OID, name: "n", source: null, add_codes: [] } },
      }),
    ).toBe("revision");
    expect(packetKind({ consumer_ref: {} })).toBe("new");
    expect(packetKind({} as never)).toBe("new");
  });

  it("revisionOf returns the target, falling back to the packet title for a missing name", () => {
    expect(revisionOf(revisionPacket())).toEqual({
      oid: OID,
      name: "GERD",
      source: "library",
      add_codes: [{ code: "40", display: "Forty" }],
    });
    const noName = revisionPacket({
      consumer_ref: { revises: { oid: ` ${OID} `, name: "" } },
      title: "Fallback title",
    });
    expect(revisionOf(noName)).toMatchObject({ oid: OID, name: "Fallback title" });
    expect(revisionOf(newPacket())).toBeNull();
  });

  it("normalizePacket keeps revises (and drops junk in it)", () => {
    const p = revisionPacket({
      consumer_ref: {
        revises: {
          oid: OID,
          name: "GERD",
          source: "weird",
          add_codes: [{ code: "" }, { code: "7" }],
        },
      },
    });
    expect(p.consumer_ref.revises).toEqual({
      oid: OID,
      name: "GERD",
      source: null,
      add_codes: [{ code: "7" }],
    });
  });
});

describe("buildEntrySteps for a revision", () => {
  const steps = buildEntrySteps(revisionPacket());
  const text = steps.join("\n");

  it("opens the existing set, makes a new version, keeps codes, adds only the listed ones", () => {
    expect(steps[0]).toBe(
      `Open the VSAC Authoring Tool and open the EXISTING value set "GERD" (OID ${OID}): Authoring tab > My Value Set Definitions.`,
    );
    expect(steps[1]).toMatch(/Create a NEW VERSION of it, or edit its draft\./);
    expect(steps[2]).toMatch(/^Keep every code that is already in the value set\./);
    expect(steps[3]).toBe(
      "Add exactly the 2 codes listed under Codes to add. Copy each code and display exactly as shown. Add no other code.",
    );
    expect(steps[steps.length - 2]).toBe(
      "Save the new version in VSAC as a draft. Do not submit it or publish it.",
    );
    expect(steps[steps.length - 1]).toBe('Click "Mark as authored" on this page.');
    expect(steps).toHaveLength(6);
  });

  it("never tells the author to create a new value set, and differs from a new packet's steps", () => {
    expect(text.toLowerCase()).not.toContain("create a new value set");
    expect(text).toContain('Never create a second value set named "GERD"');
    expect(steps).not.toEqual(buildEntrySteps(newPacket()));
    expect(buildEntrySteps(newPacket())[0]).toBe(
      "Open the VSAC Authoring Tool and create a new value set.",
    );
  });

  it("does not mention purpose fields, definition type, excluded or unverified codes, or verification", () => {
    const lower = text.toLowerCase();
    for (const w of ["purpose", "definition type", "excluded", "unverified", "verif", "steward"])
      expect(lower).not.toContain(w);
  });

  it("with no codes it says to change nothing; singular for one code", () => {
    expect(buildEntrySteps(revisionPacket({ codes: [] }))[3]).toBe(
      "No codes are listed under Codes to add. Do not change the value set.",
    );
    expect(
      buildEntrySteps(
        revisionPacket({ codes: [{ code: "40", display: "Forty", validated: true }] }),
      )[3],
    ).toMatch(/^Add exactly the 1 code listed under/);
  });
});

describe("rule box lines", () => {
  it("a revision gets the same four-line style, naming the set and its OID", () => {
    const lines = revisionRuleLines({ name: "GERD", oid: OID });
    expect(lines).toEqual([
      `Do not create a new value set. Open GERD (${OID}) and create a new version.`,
      "Add exactly the listed codes; keep every existing code.",
      "Save as a draft; do not submit or publish.",
      "Then click Mark as authored.",
    ]);
    expect(lines).toHaveLength(ENTRY_RULE_LINES.length);
    expect(lines.join(" ")).toBe(
      `Do not create a new value set. Open GERD (${OID}) and create a new version. Add exactly the listed codes; keep every existing code. Save as a draft; do not submit or publish. Then click Mark as authored.`,
    );
  });
});

describe("entrySpecToMarkdown for a revision", () => {
  const md = entrySpecToMarkdown(revisionPacket());

  it("uses the revision rule box, names the OID and headlines Codes to add", () => {
    expect(md).toContain(
      `> Do not create a new value set. Open GERD (${OID}) and create a new version.`,
    );
    expect(md).not.toContain("> Enter exactly what is listed.");
    expect(md).toContain(`- OID: ${OID}`);
    expect(md).toContain("## 3. Codes to add (2)");
    expect(md).toContain("| 40 | Forty |");
    expect(md).not.toContain("create a new value set.\n1.");
  });

  it("contains nothing beyond the entry spec (no purpose text)", () => {
    expect(md).not.toContain("SECRET-PURPOSE");
  });

  it("a new packet's Markdown is unchanged", () => {
    const m = entrySpecToMarkdown(newPacket());
    expect(m).toContain("> Enter exactly what is listed.");
    expect(m).toContain("## 5. Codes (2)");
    expect(m).toContain("SECRET-PURPOSE");
  });
});
