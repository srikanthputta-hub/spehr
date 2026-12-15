/**
 * "Finish in SPEHR": after a value set is published in VSAC, one action takes the packet the rest of the way.
 *
 *   record the VSAC result -> mark it published -> import it by OID -> mark imported -> publish it in the Value Set Library
 *   -> wire its use (when the packet carries one) -> bind the consumers that were waiting for it -> mark bound.
 *
 * Wiring the use is what makes a new set work on arrival: when `consumer_ref.use` holds a `UseSpec`
 * ({ use_type, consumer, value_set_name, config }), the database (`packet_link_use`) checks it, makes sure a
 * value_set_dependencies row exists for that consumer and name, and upserts the matching value_set_uses row; the
 * dependency is then bound with the others. No code change is needed for the consumer to act on the set.
 *
 * Every step is one of the database-checked moves the step-by-step panel already uses; this only runs them in order, and
 * it resumes from wherever the packet is (so a retry after an error never repeats a step). It reads nothing from VSAC
 * except the published expansion by OID (read-only), and it records only what it is given.
 */

import { supabase } from "@/integrations/supabase/client";
import { fetchVsacExpansion, findValueSetByOid, importVsacExpansion } from "@/lib/vsac-import";
import { isValidVsacOid } from "@/lib/value-set-registry";
import {
  readUseSpec,
  useSpecFromRequirement,
  type UseSpec,
} from "../../supabase/functions/_shared/value-set-uses";
import {
  packetLinkBinding,
  packetLinkImport,
  packetRecordVsacResult,
  packetTransition,
  type VsacPacket,
} from "@/lib/vsac-packets";

export const SINGLE_OPERATOR_NOTE =
  "single operator: one person authors and approves in this test phase";

export type FinishStep =
  | "submitted"
  | "result"
  | "published"
  | "imported-draft"
  | "linked"
  | "marked-imported"
  | "library-published"
  | "use-linked"
  | "bound"
  | "marked-bound";

export interface FinishInput {
  packet: VsacPacket;
  /** The OID VSAC assigned (defaults to the one already recorded). */
  oid?: string | null;
  version?: string | null;
  /** Who VSAC shows as steward / author; blank steward is recorded as "VSAC". */
  steward?: string | null;
  author?: string | null;
  actor: string;
  /** Called after every step with the packet as it now stands. */
  onProgress?: (step: FinishStep, packet: VsacPacket) => void;
}

const same = (a?: string | null, b?: string | null) =>
  !!a &&
  !!b &&
  a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

/** Publish a library draft (the same update the Value Set Library's Approve & Publish makes). */
export async function publishLibraryValueSet(id: string): Promise<void> {
  const { data, error } = await supabase
    .from("custom_value_sets")
    .select("status, change_history")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as { status?: string; change_history?: unknown } | null;
  if (!row) throw new Error("The imported value set was not found in the library.");
  if (row.status === "published") return;
  const history = Array.isArray(row.change_history) ? row.change_history : [];
  const { error: upErr } = await supabase
    .from("custom_value_sets")
    .update({
      status: "published",
      published_at: new Date().toISOString(),
      change_history: [
        ...history,
        {
          at: new Date().toISOString(),
          actor: "S.P.E.H.R. Terminology Services",
          change: `Status: ${row.status ?? "draft"} → published (imported from VSAC)`,
        },
      ],
      updated_at: new Date().toISOString(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
    .eq("id", id);
  if (upErr) throw new Error(upErr.message);
}

export type { UseSpec };
export { readUseSpec, useSpecFromRequirement };

/**
 * Wire a packet's use: the database validates the spec, ensures the dependency row exists and upserts the
 * value_set_uses row. Returns the dependency id to bind. Idempotent, so a retry is safe.
 */
export async function linkValueSetUse(args: {
  packetId: string;
  spec: UseSpec;
  actor: string;
}): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.rpc as any)("packet_link_use", {
    p_packet_id: args.packetId,
    p_use: args.spec,
    p_actor: args.actor,
  });
  if (error) throw new Error(error.message ?? String(error));
  if (typeof data !== "string" || !data)
    throw new Error("Wiring the value set's use returned no dependency.");
  return data;
}

/**
 * Run every remaining step. Returns the final packet. Throws on the first step that fails, with the packet left exactly
 * where it got to, so clicking again resumes.
 */
export async function finishInSpehr(input: FinishInput): Promise<VsacPacket> {
  let p = input.packet;
  const { actor } = input;
  const say = (step: FinishStep) => input.onProgress?.(step, p);
  const oid = (input.oid ?? p.vsac_oid ?? "").trim();
  if (!isValidVsacOid(oid)) throw new Error("Enter the OID VSAC assigned (dot-separated numbers).");
  if (
    p.vsac_oid &&
    p.vsac_oid.trim() !== oid &&
    p.status !== "authoring_in_vsac" &&
    p.status !== "submitted_for_steward"
  ) {
    throw new Error(
      `This packet already recorded OID ${p.vsac_oid}; it cannot change to ${oid} now.`,
    );
  }
  // A malformed use would wire the wrong behaviour; stop before any step rather than finish without it.
  const use = readUseSpec(p.consumer_ref);
  if (use.reason) throw new Error(`The packet's use is not valid: ${use.reason}`);
  if (["bound", "rejected", "withdrawn"].includes(p.status))
    throw new Error(`The packet is ${p.status}: nothing left to do.`);
  if (
    p.status === "draft" ||
    p.status === "needs_clinical_decision" ||
    p.status === "ready_to_author"
  )
    throw new Error(
      "Author the value set in VSAC first: mark the packet authored, then finish it here.",
    );

  const steward = input.steward?.trim() || p.vsac_steward || "VSAC";
  const author = input.author?.trim() || p.authored_by || actor;
  const singleOperator = same(steward, author);

  if (p.status === "authoring_in_vsac") {
    p = await packetTransition({
      packetId: p.id,
      to: "submitted_for_steward",
      actor,
      note: "Submitted for steward review in VSAC",
    });
    say("submitted");
  }
  if (p.status === "submitted_for_steward") {
    if (p.vsac_oid?.trim() !== oid || !p.vsac_steward || !p.authored_by || input.version) {
      p = await packetRecordVsacResult({
        packetId: p.id,
        oid,
        version: input.version?.trim() || p.vsac_version || null,
        steward,
        author,
        actor,
      });
      say("result");
    }
    p = await packetTransition({
      packetId: p.id,
      to: "published",
      actor,
      note: singleOperator
        ? SINGLE_OPERATOR_NOTE
        : "Published in VSAC; recorded from what VSAC shows",
    });
    say("published");
  }
  if (p.status === "published") {
    if (!p.custom_value_set_id) {
      const existing = await findValueSetByOid(oid);
      let valueSetId: string;
      if (existing) {
        valueSetId = existing.id;
      } else {
        const expansion = await fetchVsacExpansion(oid);
        const created = await importVsacExpansion(
          expansion,
          expansion.title || expansion.name || p.title,
        );
        valueSetId = created.id;
        say("imported-draft");
      }
      p = await packetLinkImport({ packetId: p.id, valueSetId, actor });
      say("linked");
    }
    p = await packetTransition({
      packetId: p.id,
      to: "imported",
      actor,
      note: "Imported from VSAC by OID",
    });
    say("marked-imported");
  }
  if (p.status === "imported") {
    if (!p.custom_value_set_id) throw new Error("No imported value set is linked to this packet.");
    await publishLibraryValueSet(p.custom_value_set_id);
    say("library-published");
    const wanted = [...(p.consumer_ref.dependency_ids ?? [])];
    if (use.spec) {
      const depId = await linkValueSetUse({ packetId: p.id, spec: use.spec, actor });
      if (!wanted.includes(depId)) wanted.push(depId);
      say("use-linked");
    }
    const waiting = wanted.filter((id) => !p.bound_dependency_ids.includes(id));
    if (waiting.length > 0) {
      p = await packetLinkBinding({ packetId: p.id, dependencyIds: waiting, actor });
      say("bound");
    }
    if (p.bound_dependency_ids.length === 0) {
      // Nothing was waiting for it (a set drafted before the use-first rule). Record that plainly; the usage panel
      // shows it as idle until something reads it.
      const noConsumer = "no consumer: nothing was waiting for this value set when it was imported";
      p = await packetLinkBinding({ packetId: p.id, dependencyIds: [], actor, note: noConsumer });
      say("bound");
      p = await packetTransition({ packetId: p.id, to: "bound", actor, note: noConsumer });
    } else {
      p = await packetTransition({
        packetId: p.id,
        to: "bound",
        actor,
        note: "Bound to the consumers that were waiting",
      });
    }
    say("marked-bound");
  }
  return p;
}
