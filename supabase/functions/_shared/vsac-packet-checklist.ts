/**
 * Plain-language, ordered steps for entering a VSAC authoring packet into the
 * VSAC Authoring Tool, generated from the packet's own fields.
 *
 * Pure and dependency-free (importable from the browser, vitest and Deno).
 * Used by the Auto Terminologist when it drafts a packet, and by the seed of
 * the Phase 1 migration (the five hand-validated packets). There is NO VSAC
 * write API: a person authors the value set by hand, so these steps are for a
 * human (or a browser agent working for one) reading the packet.
 */

export type PacketChecklistInput = {
  title: string;
  purpose?: Record<string, unknown> | null;
  code_system?: string | null;
  code_system_version?: string | null;
  definition_type?: string | null;
  grouping_oids?: string[] | null;
  codes?: Array<{ code?: string; display?: string; tty?: string }> | null;
  excluded_codes?: Array<{ code?: string; display?: string; reason?: string }> | null;
  unverified_codes?: Array<{ code?: string; display?: string; note?: string }> | null;
  reuse_candidates?: Array<{
    oid?: string;
    name?: string;
    fit?: string;
    note?: string;
  }> | null;
  clinical_questions?: Array<{ id?: string; decision?: string | null }> | null;
  consumer_ref?: {
    dependency_names?: string[];
    verification?: string;
    /** Set when this packet is a NEW VERSION of an existing value set, not a new one. */
    revises?: { oid?: string; name?: string } | null;
  } | null;
};

const PURPOSE_FIELDS: Array<[string, string]> = [
  ["clinical_focus", "Clinical Focus"],
  ["data_element_scope", "Data Element Scope"],
  ["inclusion_criteria", "Inclusion Criteria"],
  ["exclusion_criteria", "Exclusion Criteria"],
];

const MAX_LISTED = 12;

function listed<T>(items: T[], render: (x: T) => string): string {
  const shown = items.slice(0, MAX_LISTED).map(render).join("; ");
  return items.length > MAX_LISTED ? `${shown}; and ${items.length - MAX_LISTED} more` : shown;
}

function codeLabel(c: { code?: string; display?: string }): string {
  const code = String(c.code ?? "").trim();
  const display = String(c.display ?? "").trim();
  return code ? `${code}${display ? ` ${display}` : ""}` : display;
}

export function buildEntryChecklist(p: PacketChecklistInput): string[] {
  const steps: string[] = [];
  const codes = p.codes ?? [];
  const excluded = p.excluded_codes ?? [];
  const unverified = p.unverified_codes ?? [];
  const reuse = p.reuse_candidates ?? [];
  const undecided = (p.clinical_questions ?? []).filter(
    (q) => q.decision == null || String(q.decision).trim() === "",
  );
  const system = String(p.code_system ?? "").trim();
  const version = String(p.code_system_version ?? "").trim();
  const depNames = (p.consumer_ref?.dependency_names ?? []).filter(Boolean);

  steps.push("Open the VSAC Authoring Tool and sign in with your VSAC author account.");

  const revOid = String(p.consumer_ref?.revises?.oid ?? "").trim();
  if (revOid) {
    // A new version of a value set that already exists: never create a second one.
    const revName = String(p.consumer_ref?.revises?.name ?? "").trim() || p.title;
    const toAdd = codes.length > 0 ? codes : unverified;
    return [
      steps[0],
      `This is a NEW VERSION of "${revName}" (OID ${revOid}). Do not create a new value set.`,
      `In Authoring > My Value Set Definitions, open "${revName}" (OID ${revOid}) and create a new version, or edit its draft.`,
      "Keep every code that is already in the value set.",
      toAdd.length > 0
        ? `Add exactly these ${toAdd.length} code(s)${codes.length > 0 ? "" : " (not validated yet: check each in VSAC first and add it only if VSAC shows it Active)"}: ${listed(toAdd, (c) => codeLabel(c))}.`
        : "No code to add is listed in this packet yet. Do not change the value set until there is one.",
      "Let VSAC validate the code list; anything it flags overrides this packet.",
      "Save the new version as a draft. Do not submit or publish it until a person has reviewed it.",
    ];
  }

  steps.push(
    reuse.length > 0
      ? `Reuse check first. Open each of these in VSAC and confirm it is still Active and maintained before deciding to import it instead of authoring: ${listed(
          reuse,
          (r) =>
            `${r.oid ?? "?"} "${r.name ?? ""}"${r.fit ? ` (${String(r.fit).replace(/_/g, " ").replace(/vsac/gi, "VSAC")})` : ""}`,
        )}.`
      : `Reuse check first. Search VSAC for an existing value set that already covers "${p.title}". None was identified when this packet was drafted.`,
  );

  if (undecided.length > 0) {
    steps.push(
      `Do not start authoring until the ${undecided.length} open clinical question(s) in this packet are decided${
        undecided.some((q) => q.id)
          ? ` (${undecided
              .map((q) => q.id)
              .filter(Boolean)
              .join(", ")})`
          : ""
      }. The answers can change which codes belong in the set.`,
    );
  }

  steps.push(`Create a new value set named exactly "${p.title}".`);
  steps.push(
    "Choose your steward organization. The steward who approves and publishes must be a different person from the author.",
  );

  for (const [key, label] of PURPOSE_FIELDS) {
    const v = String((p.purpose ?? {})[key] ?? "").trim();
    steps.push(
      v
        ? `Enter the ${label} purpose field exactly as written here: ${v}`
        : `The ${label} purpose field is empty in this packet. Write it before authoring.`,
    );
  }

  if (system) {
    steps.push(`Set the code system to ${system}${version ? ` (${version})` : ""}.`);
  } else {
    steps.push("The code system is not set in this packet. Decide it before authoring.");
  }

  const dt = String(p.definition_type ?? "extensional");
  if (dt === "intensional") {
    steps.push(
      "Set the definition type to Intensional: define the set by hierarchy rules, then review the generated expansion against this packet.",
    );
  } else if (dt === "grouping") {
    const oids = p.grouping_oids ?? [];
    steps.push(
      `Set the definition type to Grouping and include these value set OIDs: ${oids.length ? oids.join(", ") : "(none listed yet)"}.`,
    );
  } else {
    steps.push("Set the definition type to Extensional: every code is added explicitly.");
  }

  if (codes.length > 0) {
    const tty = new Map<string, number>();
    for (const c of codes) if (c.tty) tty.set(c.tty, (tty.get(c.tty) ?? 0) + 1);
    const ttyNote = tty.size
      ? ` (${[...tty.entries()].map(([k, n]) => `${n} ${k}`).join(", ")})`
      : "";
    steps.push(
      `Add the ${codes.length} validated code(s) listed under Codes in this packet${ttyNote}. Copy each code and display exactly as shown.`,
    );
  } else {
    steps.push(
      "No code in this packet has been validated yet. Do not add any code until it has been checked (next steps).",
    );
  }

  if (excluded.length > 0) {
    steps.push(
      `Do NOT add these deliberately excluded codes: ${listed(
        excluded,
        (e) =>
          `${codeLabel(e)} (${String(e.reason ?? "excluded")
            .trim()
            .replace(/\.$/, "")})`,
      )}.`,
    );
  }

  if (unverified.length > 0) {
    steps.push(
      `Check the ${unverified.length} unverified code(s) in VSAC. Add one only if VSAC shows it Active and no open clinical question rules it out: ${listed(
        unverified,
        (u) => codeLabel(u),
      )}.`,
    );
  }

  steps.push(
    "Let VSAC validate the code list. VSAC re-validates every code against the current code system release; anything it flags overrides this packet, so correct the packet and tell the steward.",
  );
  steps.push("Save the value set and submit it to your steward for review and publication.");
  steps.push(
    "When VSAC assigns the OID and the steward publishes, record the OID, version, steward and author on this packet in SPEHR. SPEHR refuses to mark it published if the author and the steward are the same person.",
  );

  if (depNames.length > 0) {
    steps.push(
      `In SPEHR's Value Set Library, import the value set by OID. Confirm the imported name matches ${depNames
        .map((n) => `"${n}"`)
        .join(
          " / ",
        )} exactly; SPEHR links dependencies by exact name, so if it differs bind it by hand.`,
    );
    steps.push(
      `Promote the imported draft to published after clinical review, then bind it to the waiting consumer(s): ${depNames.join(", ")}.`,
    );
  } else {
    steps.push(
      "In SPEHR's Value Set Library, import the value set by OID, promote it to published after clinical review, then bind it to whatever is waiting on it (or record that nothing is).",
    );
  }

  const verification = String(p.consumer_ref?.verification ?? "").trim();
  if (verification) steps.push(`Prove it works with a seeded test patient: ${verification}`);

  return steps;
}
