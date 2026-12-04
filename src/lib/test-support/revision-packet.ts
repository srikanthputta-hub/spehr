import { normalizePacket, type VsacPacket } from "../vsac-packets";

export const REVISION_OID = "2.16.840.1.113883.3.9999.1";

/** A verified, ready-to-author packet that is a NEW VERSION of the library set "GERD". */
export function revisionPacket(over: Record<string, unknown> = {}): VsacPacket {
  return normalizePacket({
    id: "22222222-2222-2222-2222-222222222222",
    slug: "gerd-22222222",
    status: "ready_to_author",
    title: "GERD",
    consumer_ref: {
      dependency_names: [],
      files: [],
      revises: {
        oid: REVISION_OID,
        name: "GERD",
        source: "library",
        add_codes: [{ code: "40", display: "Forty" }],
      },
    },
    purpose: { clinical_focus: "SECRET-PURPOSE" },
    code_system: "SNOMED CT",
    code_system_version: "SNOMED CT US 20260301",
    definition_type: "extensional",
    codes: [
      { code: "40", display: "Forty", validated: true },
      { code: "41", display: "Forty-one", validated: true },
    ],
    verification_status: "passed",
    ...over,
  });
}
