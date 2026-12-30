import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CriticalResult, TaskEvent } from "@/lib/worklists";
import type { DischargeState } from "@/lib/worklist-data";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

import { criticalBadge } from "./CriticalResultsBadge";
import { CriticalTable } from "./CriticalResultsWorklist";
import { ChecklistView } from "./DischargeChecklist";
import { MedicationWorklist } from "./MedicationWorklist";
import { LiveSection } from "./parts";
import { buildDoses } from "@/lib/worklists";

const NOW = Date.parse("2026-12-22T20:00:00Z");
const ago = (m: number) => new Date(NOW - m * 60_000).toISOString();
const html = (el: ReactElement) => renderToStaticMarkup(el);
const text = (el: ReactElement) =>
  html(el)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
const result = (over: Partial<CriticalResult> = {}): CriticalResult => ({
  result_kind: "lab",
  result_id: "r1",
  mrn: "M1",
  patient_name: "Ann Lee",
  room: "101-A",
  patient_status: "Admitted",
  facility_name: "Memorial Hospital",
  department: null,
  test_name: "Troponin I",
  result_text: "2.93 ng/mL",
  reference_range: "<0.04",
  resulted_at: ago(45),
  ...over,
});

describe("critical results", () => {
  it("escalates in text, not only in colour", () => {
    const show = (r: CriticalResult) =>
      text(<CriticalTable results={[r]} now={NOW} onAcknowledge={() => {}} />);
    expect(show(result())).toContain("Overdue by 15 min");
    expect(show(result({ resulted_at: ago(5) }))).toContain("Due in 25 min");
  });
  it("never reads as clear when the count is unknown", () => {
    expect(criticalBadge(null, "offline", NOW).tone).toBe("unknown");
    expect(criticalBadge([], "offline", NOW).tone).toBe("unknown");
    expect(criticalBadge(null, null, NOW).tone).toBe("loading");
    expect(criticalBadge([], null, NOW).tone).toBe("clear");
    expect(criticalBadge([result()], null, NOW)).toMatchObject({
      tone: "critical",
      count: 1,
      text: "critical result not acknowledged, 1 overdue",
    });
  });
  it("a failed list says so instead of showing nothing", () => {
    const out = text(
      <LiveSection read={{ data: null, error: "offline", refresh: async () => {} }}>
        {() => <p>rows</p>}
      </LiveSection>,
    );
    expect(out).toContain("could not be read");
    expect(out).not.toContain("rows");
  });
});

describe("medication list", () => {
  it("disables selection of a held order and of every dose for a non-nurse", () => {
    const base = {
      mrn: "M1",
      patient_mrn: "M1",
      drug_name: null,
      dose: "1 g",
      route: "IV",
      frequency: "Q8H",
      created_at: ago(90),
      administered_at: null,
    };
    const doses = buildDoses(
      [
        { ...base, id: "a", medication_name: "Ceftriaxone", status: "Approved" },
        { ...base, id: "b", medication_name: "Penicillin", status: "HELD_SAFETY_REVIEW" },
      ],
      [],
      [],
      NOW,
    );
    const render = (canGive: string | null) =>
      html(
        <MedicationWorklist
          doses={doses}
          patients={new Map()}
          charted={[]}
          actor={{ name: "Sarah", role: "RN" }}
          canGive={canGive}
          now={NOW}
          onChanged={() => {}}
        />,
      );
    const nurse = render(null);
    expect(nurse).toContain('aria-label="Select Ceftriaxone for M1"');
    expect(nurse).not.toContain("Select Penicillin");
    expect(nurse).toContain("Held for safety review");
    const boxes = (s: string) => s.match(/<input[^>]*>/g) ?? [];
    // The first box is the patient's own, so ticking everything never reaches across patients.
    expect(boxes(nurse)[0]).toContain("Select every dose of M1 that can be given");
    expect(boxes(nurse).map((b) => b.includes("disabled"))).toEqual([false, false]);
    expect(boxes(render("Only a nurse")).every((b) => b.includes("disabled"))).toBe(true);
  });
});

describe("discharge checklist", () => {
  const state = (over: Partial<DischargeState> = {}): DischargeState => ({
    admissionTime: ago(600),
    admitted: true,
    facility: "Memorial Hospital",
    events: [],
    criticals: [],
    pending: ["BNP"],
    appointments: [],
    ...over,
  });
  const show = (s: DischargeState) =>
    html(<ChecklistView mrn="M1" state={s} busy={null} onToggle={() => {}} />);
  const box = (out: string, key: string) =>
    out.match(new RegExp(`<input[^>]*id="discharge-${key}"[^>]*>`))![0];

  it("shows the pending count and blocks while a critical result is open", () => {
    expect(show(state())).toContain("(1 pending)");
    expect(box(show(state()), "pending_results")).not.toContain("disabled");
    const blocked = show(state({ criticals: [result()] }));
    expect(blocked).toContain("Discharge blocked");
    expect(box(blocked, "pending_results")).toContain("disabled");
  });
  it("shows who confirmed an item and when", () => {
    const done: TaskEvent = {
      id: "e",
      mrn: "M1",
      category: "discharge",
      task_key: "follow_up",
      event: "done",
      detail: "Dr. Patel, 2 Jan",
      actor: "Sarah Jenkins, RN",
      actor_role: "RN",
      created_at: "2026-12-22T19:55:00Z",
    };
    const out = show(state({ events: [done] }));
    expect(out).toContain("Sarah Jenkins, RN, 22 Dec 2026, 19:55 UTC: Dr. Patel, 2 Jan");
    expect(box(out, "follow_up")).toContain("checked");
  });
});
