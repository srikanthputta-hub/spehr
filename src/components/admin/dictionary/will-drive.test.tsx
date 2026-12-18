/**
 * To author rows say what a catalogue order will drive once imported ("Will drive: chart chip "HF""), and the packet
 * keeps its use through normalizePacket so "Finish in SPEHR" can wire it.
 */
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => undefined, from: () => ({}) },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...rest }: { children?: ReactNode }) => (
    <a {...(rest as object)}>{children}</a>
  ),
}));

import { BoardLists, willDriveFor } from "./AuthoringBoard";
import { normalizePacket } from "@/lib/vsac-packets";
import { readUseSpec } from "@/lib/vsac-finish";
import { revisionPacket } from "@/lib/test-support/revision-packet";
import {
  ANTIBIOTICS,
  BLOOD_CULTURES,
  USE_CATALOGUE,
  WAVE4_SEEDED_USES,
} from "../../../../supabase/functions/_shared/use-catalogue";

const HF_USE = {
  use_type: "chart_chip",
  consumer: "Patient Condition Flags",
  value_set_name: "SPEHR Heart Failure",
  config: { label: "HF", title: "Heart failure", order: 90 },
};
const packet = (slug: string, consumer_ref: Record<string, unknown>) =>
  normalizePacket({
    ...(revisionPacket() as unknown as Record<string, unknown>),
    id: `id-${slug}`,
    slug,
    title: slug,
    status: "ready_to_author",
    verification_status: "passed",
    consumer_ref: { dependency_names: [], dependency_ids: ["d"], files: [], ...consumer_ref },
  });

describe("Will drive", () => {
  it("normalizePacket keeps the use, so Finish in SPEHR reads it", () => {
    const p = packet("hf", { use: HF_USE });
    expect(p.consumer_ref.use).toEqual(HF_USE);
    expect(readUseSpec(p.consumer_ref).spec).toEqual(HF_USE);
    // a malformed one is kept as stored, so Finish refuses it instead of finishing without it
    const bad = packet("bad", { use: { ...HF_USE, use_type: "billing" } });
    expect(readUseSpec(bad.consumer_ref).reason).toMatch(/unknown use_type/);
  });

  it("is a line for a packet with a valid use, and nothing otherwise", () => {
    expect(willDriveFor(packet("hf", { use: HF_USE }))).toBe('Will drive: chart chip "HF"');
    expect(willDriveFor(packet("none", {}))).toBeNull();
    expect(
      willDriveFor(
        packet("bmp", {
          use: {
            use_type: "order_panel",
            consumer: "Physician Order Panels",
            value_set_name: "SPEHR Basic Metabolic Panel",
            config: {
              label: "Basic Metabolic Panel",
              description: "",
              category: "Chemistry",
              order: 10,
              max_members: 25,
            },
          },
        }),
      ),
    ).toBe('Will drive: lab order panel "Basic Metabolic Panel"');
    // wave 2 step 3: care gaps and data-defined order sets
    expect(
      willDriveFor(
        packet("statins", {
          use: {
            use_type: "care_gap",
            consumer: "Care Gaps",
            value_set_name: "SPEHR Statins",
            config: {
              gap_key: "statin-acs",
              message: "No statin after acute coronary syndrome",
              severity: "MODERATE",
              condition_set: "SPEHR Acute Coronary Syndrome",
              expected_set: "SPEHR Statins",
              lookback_days: 365,
              rule_order: 10,
            },
          },
        }),
      ),
    ).toBe(
      "Will drive: MODERATE care gap (statin-acs: SPEHR Acute Coronary Syndrome without SPEHR Statins in 365 d)",
    );
    expect(
      willDriveFor(
        packet("anaphylaxis", {
          use: {
            use_type: "order_set_suggestion",
            consumer: "CDS Order Sets",
            value_set_name: "SPEHR Anaphylaxis",
            config: {
              order_set_id: "anaphylaxis",
              label: "🔴 Anaphylaxis — emergency order set suggested",
              severity: "critical",
              findings_only: false,
              items: [{ kind: "med", code: "3992", display: "Epinephrine", dose: "0.5 mg" }],
            },
          },
        }),
      ),
    ).toBe('Will drive: order set "anaphylaxis" (1 item)');
    // wave 3: one care_gap row carrying several gaps, and the HRRP cohort tile
    expect(
      willDriveFor(
        packet("antiplatelets", {
          use: {
            use_type: "care_gap",
            consumer: "Care Gaps",
            value_set_name: "SPEHR Antiplatelet Agents",
            config: {
              gap_key: "antiplatelet-acs",
              message: "No antiplatelet for acute coronary syndrome",
              severity: "HIGH",
              condition_set: "SPEHR Acute Coronary Syndrome",
              expected_set: "SPEHR Antiplatelet Agents",
              lookback_days: 365,
              rule_order: 12,
              gaps: [
                {
                  gap_key: "antithrombotic-ischemic-stroke",
                  message: "No antithrombotic after ischaemic stroke",
                  severity: "MODERATE",
                  condition_set: "SPEHR Ischemic Stroke",
                  expected_set: "SPEHR Antiplatelet Agents",
                  lookback_days: 365,
                  rule_order: 15,
                },
              ],
            },
          },
        }),
      ),
    ).toBe(
      "Will drive: HIGH care gap (antiplatelet-acs: SPEHR Acute Coronary Syndrome without SPEHR Antiplatelet Agents in 365 d) + 1 more (antithrombotic-ischemic-stroke: SPEHR Ischemic Stroke without SPEHR Antiplatelet Agents)",
    );
    expect(
      willDriveFor(
        packet("hrrp", {
          use: {
            use_type: "cohort_tile",
            consumer: "Cohort Counts Strip",
            value_set_name: "SPEHR Readmission Risk Conditions (HRRP)",
            config: {
              tile_key: "readmission-risk",
              label: "Readmission Risk",
              subtitle: "CMS HRRP conditions value set",
              description: "acute MI, heart failure, pneumonia, COPD",
              order: 20,
            },
          },
        }),
      ),
    ).toBe('Will drive: cohort tile "Readmission Risk"');
    expect(willDriveFor(packet("bad", { use: { ...HF_USE, config: {} } }))).toBeNull();
  });

  it("wave 4: the antibiotic and blood-culture orders, and the seeded diabetes gap and registry tiles", () => {
    const order = (n: string) => USE_CATALOGUE.find((o) => o.name === n)!;
    expect(willDriveFor(packet("antibiotics", { use: order(ANTIBIOTICS).use }))).toBe(
      "Will drive: HIGH care gap (antibiotic-sepsis: Sepsis Indicators without SPEHR Systemic Antibiotics in 14 d) + 1 more (antibiotic-cap: SPEHR Community Acquired Pneumonia without SPEHR Systemic Antibiotics)",
    );
    expect(willDriveFor(packet("cultures", { use: order(BLOOD_CULTURES).use }))).toBe(
      "Will drive: HIGH care gap (blood-culture-sepsis: Sepsis Indicators without SPEHR Blood Culture Procedures in 7 d)",
    );
    expect(
      WAVE4_SEEDED_USES.map((u) => willDriveFor(packet(u.value_set_name, { use: u }))),
    ).toEqual([
      "Will drive: INFO care gap (statin-diabetes: Type 2 diabetes mellitus without SPEHR Statins in 365 d)",
      'Will drive: cohort tile "COPD"',
      'Will drive: cohort tile "Diabetes"',
      'Will drive: cohort tile "Stroke"',
      'Will drive: cohort tile "AF"',
      'Will drive: cohort tile "Heart Failure"',
      'Will drive: cohort tile "Oncology"',
    ]);
  });

  it("shows on the To author row, under the existing caption, keeping the row's test id", () => {
    const out = renderToStaticMarkup(
      <BoardLists packets={[packet("with-use", { use: HF_USE }), packet("plain", {})]} />,
    );
    expect(out).toContain('data-testid="to-author-row-with-use"');
    expect(out).toContain('data-testid="to-author-row-plain"');
    expect(out.match(/data-testid="row-will-drive"/g)).toHaveLength(1);
    expect(out).toContain("Will drive: chart chip &quot;HF&quot;");
    const row = out.split('data-testid="to-author-row-with-use"')[1];
    expect(row.indexOf('data-testid="row-caption"')).toBeLessThan(row.indexOf("row-will-drive"));
  });
});
