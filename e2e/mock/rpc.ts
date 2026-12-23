import { DIABETIC, hoursAgo } from "./data";

/** Answers for database functions; anything not listed answers null. */
export type RpcReplies = Record<string, (args: Record<string, unknown>) => unknown>;

export const REPLIES: RpcReplies = {
  // Another browser holds the automation lease, so this one never runs the simulation.
  claim_automation_lease: () => false,
  open_critical_results: (a) =>
    [
      {
        result_kind: "lab",
        result_id: "lab-potassium",
        test_name: "Potassium",
        result_text: "Potassium: 6.9 mmol/L [CRITICAL]",
        reference_range: "3.5–5.1 mmol/L",
        resulted_at: hoursAgo(0.2),
        mrn: DIABETIC.mrn,
        patient_name: "Marcus Oyelaran",
        patient_status: "Admitted",
        facility_name: DIABETIC.facility,
        department: "Internal Medicine",
        room: DIABETIC.room,
      },
    ].filter(
      (r) => (!a.p_facility || r.facility_name === a.p_facility) && (!a.p_mrn || r.mrn === a.p_mrn),
    ),
};
