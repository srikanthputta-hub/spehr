/**
 * Verification backstops for the text typed into VSAC: `vsac_text_safe` (no character VSAC rejects)
 * and `purpose_publishable` (no placeholder text). Both are ERROR checks, so an unsafe or
 * unfinished packet can never reach To author. No network: a grouping packet needs no lookups.
 */
import { describe, expect, it } from "vitest";
import {
  createSnomedResolver,
  makeHttpEnv,
  verifyPacket,
  type PacketForVerification,
  type VerifyContext,
  type VerifyOutcome,
} from "../../supabase/functions/_shared/vsac-packet-verification";
import { vsacSafeText } from "../../supabase/functions/_shared/vsac-safe-text";

const ctx = (): VerifyContext => ({
  env: makeHttpEnv({
    fetchImpl: async () => ({ status: 503, json: async () => ({}) }),
    sleep: async () => {},
    rateGapMs: 0,
    maxRequests: 0,
  }),
  snomed: createSnomedResolver({ fhirBase: "https://tx.example.org/r4" }),
  lookupDependencies: async () => ({ ok: true, found: [] }),
  publishedValueSets: [],
  nowIso: () => "2026-12-04T00:00:00.000Z",
});

const GOOD = {
  clinical_focus:
    "SNOMED CT concept for hypertension, used in SPEHR for clinical decision support.",
  data_element_scope: "Diagnosis, Active",
  inclusion_criteria: "Includes SNOMED CT concept 38341003 (Hypertension).",
  exclusion_criteria: "Excludes inactive and retired concepts.",
};
const packet = (over: Record<string, unknown> = {}): PacketForVerification => ({
  title: "Hypertension",
  consumer_ref: { dependency_names: [], dependency_ids: [] },
  purpose: { ...GOOD },
  code_system: "SNOMED CT",
  code_system_version: "SNOMED CT International 20260701",
  definition_type: "grouping",
  grouping_oids: [],
  codes: [],
  excluded_codes: [],
  clinical_questions: [],
  vsac_oid: null,
  ...over,
});
const checks = (o: VerifyOutcome) => (o.kind === "inconclusive" ? o.checks : o.verification.checks);
const check = (o: VerifyOutcome, name: string) => checks(o).find((c) => c.name === name);

const INCIDENT_FOCUS =
  'The purpose of this value set is to represent SNOMED CT concepts for "Condition coverage for "Hypertension"" for CDS use flagged by Auto Terminologist · Proactive Sweep. A human steward should refine this description with the specific clinical protocol or use case before publishing in VSAC.';

describe("verification: vsac_text_safe", () => {
  it("passes finished ASCII text", async () => {
    expect(check(await verifyPacket(packet(), ctx()), "vsac_text_safe")).toMatchObject({
      ok: true,
      severity: "error",
    });
  });

  it("fails a packet whose clinical focus carries the middle dot, naming the character and position", async () => {
    const focus = `${"x".repeat(186)}· tail`;
    const out = await verifyPacket(packet({ purpose: { ...GOOD, clinical_focus: focus } }), ctx());
    expect(check(out, "vsac_text_safe")).toMatchObject({
      ok: false,
      severity: "error",
      detail: "Clinical focus contains a character VSAC rejects: '·' (U+00B7) at position 187.",
    });
    if (out.kind !== "inconclusive")
      expect(out.verification.failures).toContain(
        "Clinical focus contains a character VSAC rejects: '·' (U+00B7) at position 187.",
      );
  });

  it("fails an unsafe title, and passes again once the text is sanitised", async () => {
    const bad = packet({
      title: "High–Acuity",
      purpose: { ...GOOD, data_element_scope: "Dx Active" },
    });
    const failed = await verifyPacket(bad, ctx());
    expect(check(failed, "vsac_text_safe")?.ok).toBe(false);
    expect(check(failed, "vsac_text_safe")?.detail).toMatch(
      /^Title contains .*Data element scope contains /,
    );

    const fixed = packet({
      title: vsacSafeText(bad.title as string),
      purpose: { ...GOOD, data_element_scope: vsacSafeText("Dx Active") },
    });
    expect(check(await verifyPacket(fixed, ctx()), "vsac_text_safe")?.ok).toBe(true);
  });
});

describe("verification: purpose_publishable", () => {
  it("passes finished text", async () => {
    expect(check(await verifyPacket(packet(), ctx()), "purpose_publishable")).toMatchObject({
      ok: true,
      severity: "error",
    });
  });

  it.each([
    ["Condition coverage for", { title: 'Condition coverage for "X"' }],
    ["Allergen-class coverage for", { title: 'Allergen-class coverage for "X"' }],
    ["Drug-Allergy coverage for", { title: "Drug-Allergy coverage for Penicillins" }],
    [
      "Auto Terminologist",
      { purpose: { ...GOOD, clinical_focus: "From the Auto Terminologist." } },
    ],
    ["flagged by", { purpose: { ...GOOD, clinical_focus: "Concepts FLAGGED BY the engine." } }],
    [
      "A human steward should refine",
      { purpose: { ...GOOD, exclusion_criteria: "a human steward should refine this" } },
    ],
    ["(e.g.,", { purpose: { ...GOOD, inclusion_criteria: "Includes the set (e.g., a, b)." } }],
    ["Not validated", { purpose: { ...GOOD, inclusion_criteria: "not validated: check in VSAC" } }],
  ])("fails on %s (case-insensitive), naming the phrase", async (phrase, over) => {
    const out = await verifyPacket(packet(over), ctx());
    const c = check(out, "purpose_publishable");
    expect(c).toMatchObject({ ok: false, severity: "error" });
    expect(c?.detail).toContain(`"${phrase}"`);
    if (out.kind !== "inconclusive") expect(out.verification.failures).toContain(c?.detail);
  });

  it("the real incident text trips both checks, and its sanitised form still fails purpose_publishable", async () => {
    const raw = await verifyPacket(
      packet({ purpose: { ...GOOD, clinical_focus: INCIDENT_FOCUS } }),
      ctx(),
    );
    expect(check(raw, "vsac_text_safe")?.ok).toBe(false);
    expect(check(raw, "purpose_publishable")?.ok).toBe(false);
    // sanitising removes the dot but not the placeholder wording: only a rewrite fixes that
    const clean = await verifyPacket(
      packet({ purpose: { ...GOOD, clinical_focus: vsacSafeText(INCIDENT_FOCUS) } }),
      ctx(),
    );
    expect(check(clean, "vsac_text_safe")?.ok).toBe(true);
    expect(check(clean, "purpose_publishable")?.ok).toBe(false);
  });

  it("is independent of the other checks: it still runs for a packet that fails them", async () => {
    const out = await verifyPacket(
      packet({ purpose: { clinical_focus: "flagged by x" }, title: "" }),
      ctx(),
    );
    expect(check(out, "required_fields")?.ok).toBe(false);
    expect(check(out, "purpose_publishable")?.ok).toBe(false);
  });
});
