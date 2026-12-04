/**
 * A stand-in for the two packet RPCs the promotion pass calls, applied to a fake-supabase table.
 * It emulates exactly what the real SQL guarantees that the engine relies on (so a test fails if the
 * engine stops matching it): the packet_update_fields key whitelist and shape checks, the CHECK that every
 * entry in `codes` has validated = true, the Phase 1b trigger that resets verification to 'pending' when a
 * content column changes, `updated_at` / `version` bumps, and packet_transition's clinical-question check.
 * The real functions are exercised against Postgres in vsac-*.db.test.ts.
 */
import type { FakeDb, Row } from "./fake-supabase";

const UPDATABLE = [
  "title",
  "consumer",
  "consumer_ref",
  "purpose",
  "code_system",
  "code_system_version",
  "definition_type",
  "grouping_oids",
  "codes",
  "excluded_codes",
  "unverified_codes",
  "reuse_candidates",
  "entry_checklist",
  "notes",
  "priority",
];
const CONTENT = [
  "title",
  "consumer_ref",
  "purpose",
  "code_system",
  "code_system_version",
  "definition_type",
  "grouping_oids",
  "codes",
  "excluded_codes",
  "clinical_questions",
];
const EDITABLE_STATUS = ["draft", "needs_clinical_decision", "ready_to_author"];

export type RpcCall = { fn: string; args: Row };

export function installPacketRpc(db: FakeDb): {
  calls: RpcCall[];
  setFailure: (f: Row | null) => void;
} {
  const calls: RpcCall[] = [];
  let failure: Row | null = null;
  let tick = 0;
  db.rpc.mockImplementation(async (fn: string, args: Row = {}) => {
    if (fn !== "packet_update_fields" && fn !== "packet_transition")
      return { data: null, error: null };
    calls.push({ fn, args });
    if (failure) return { data: null, error: failure };
    const row = (db.tables.vsac_authoring_packets ?? []).find((r) => r.id === args.p_packet_id);
    if (!row) return { data: null, error: { message: "packet not found" } };
    if (!args.p_actor) return { data: null, error: { message: "actor is required" } };

    if (fn === "packet_update_fields") {
      const patch = args.p_patch as Row;
      const bad = Object.keys(patch).filter((k) => !UPDATABLE.includes(k));
      if (bad.length) return { data: null, error: { message: `field(s) not editable: ${bad}` } };
      if (!EDITABLE_STATUS.includes(row.status))
        return { data: null, error: { message: `packet is ${row.status}` } };
      if (
        "codes" in patch &&
        !(patch.codes as Row[]).every((c) => c && c.code && c.validated === true)
      )
        return { data: null, error: { message: "every entry in codes needs validated = true" } };
      if (
        "unverified_codes" in patch &&
        !(patch.unverified_codes as Row[]).every((c) => c && String(c.display ?? "").trim())
      )
        return {
          data: null,
          error: { message: "every entry in unverified_codes needs a display" },
        };
      if (
        "consumer_ref" in patch &&
        (typeof patch.consumer_ref !== "object" || !patch.consumer_ref)
      )
        return { data: null, error: { message: "consumer_ref must be a JSON object" } };
      const before = JSON.stringify(CONTENT.map((k) => row[k]));
      Object.assign(row, JSON.parse(JSON.stringify(patch)));
      row.version = (row.version ?? 1) + 1;
      row.updated_at = `2026-12-04T00:00:00.${String(++tick).padStart(6, "0")}+00:00`;
      if (JSON.stringify(CONTENT.map((k) => row[k])) !== before) {
        row.verification_status = "pending";
        row.verified_at = null;
      }
      return { data: row, error: null };
    }

    // packet_transition (only the checks the promotion pass can hit)
    if (args.p_to === "ready_to_author") {
      const undecided = (row.clinical_questions ?? []).filter((q: Row) => !q?.decision).length;
      if (undecided > 0)
        return { data: null, error: { message: `${undecided} clinical question(s) undecided` } };
    }
    row.status = args.p_to;
    row.notes = [row.notes, args.p_note].filter(Boolean).join("\n") || null;
    row.updated_at = `2026-12-04T00:00:00.${String(++tick).padStart(6, "0")}+00:00`;
    return { data: row, error: null };
  });
  return { calls, setFailure: (f) => (failure = f) };
}
