/**
 * Import-by-OID for the authoring-packet flow.
 *
 * The same sequence the Value Set Library's "Import from VSAC" dialog and the
 * Auto Terminologist's "Import Now" use, as a plain function: `umls-proxy`
 * `vsacExpand` (read-only call to VSAC), then `buildVsacImportInsert()` from
 * the shared value-set registry, then one insert into `custom_value_sets` as a
 * DRAFT. (Both existing call sites inline this; neither exports it.)
 *
 * Deliberate difference: this does NOT call `linkPendingDependencies()`. That
 * helper silently binds any dependency whose name matches exactly. In the
 * packet flow, binding is an explicit, audited human step (`packet_link_binding`).
 */
import { supabase } from "@/integrations/supabase/client";
import {
  buildVsacImportInsert,
  isValidVsacOid,
  type VsacExpansionResult,
} from "@/lib/value-set-registry";

/** Map the raw `umls-proxy` vsacExpand payload to the shared expansion shape. */
export function toVsacExpansion(data: Record<string, unknown>): VsacExpansionResult {
  return {
    oid: String(data.oid ?? ""),
    name: (data.name as string | null | undefined) ?? null,
    title: (data.title as string | null | undefined) ?? null,
    total: Number(data.total ?? 0),
    type:
      data.type === "grouping" || data.type === "intensional"
        ? (data.type as "grouping" | "intensional")
        : "extensional",
    codes: Array.isArray(data.codes) ? (data.codes as VsacExpansionResult["codes"]) : [],
    publisher: (data.publisher as string | null | undefined) ?? null,
  };
}

/** Read-only: ask VSAC (through umls-proxy) to expand a value set by OID. */
export async function fetchVsacExpansion(oid: string): Promise<VsacExpansionResult> {
  const clean = oid.trim();
  if (!isValidVsacOid(clean)) {
    throw new Error(`"${clean}" doesn't look like a VSAC OID (dot-separated numbers).`);
  }
  const { data, error } = await supabase.functions.invoke("umls-proxy", {
    body: { action: "vsacExpand", params: { oid: clean } },
  });
  if (error) {
    let detail = error.message ?? "Failed to reach VSAC";
    try {
      // supabase-js FunctionsHttpError exposes the raw Response on `.context`
      const ctx = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context;
      if (ctx && typeof ctx.json === "function") {
        const body = await ctx.json();
        if (body?.error) detail = body.error;
      }
    } catch {
      // fall back to the generic message
    }
    throw new Error(detail);
  }
  if (data?.error) throw new Error(String(data.error));
  return toVsacExpansion(data as Record<string, unknown>);
}

export type ExistingValueSet = { id: string; name: string; status: string };

/** A local value set already stored under this OID, if any (import would duplicate it). */
export async function findValueSetByOid(oid: string): Promise<ExistingValueSet | null> {
  const { data, error } = await supabase
    .from("custom_value_sets")
    .select("id, name, status")
    .eq("oid", oid)
    .limit(1);
  if (error) throw new Error(error.message);
  const row = data?.[0] as ExistingValueSet | undefined;
  return row ?? null;
}

/**
 * Insert the expansion as a draft custom value set and return its id. Refuses to
 * create a second row for an OID that already exists locally.
 */
export async function importVsacExpansion(
  expansion: VsacExpansionResult,
  name: string,
): Promise<{ id: string; name: string; codeCount: number }> {
  const existing = await findValueSetByOid(expansion.oid);
  if (existing) {
    throw new Error(
      `A value set already exists for this OID: "${existing.name}" (${existing.status}). Link that one instead of importing a duplicate.`,
    );
  }
  const insert = buildVsacImportInsert(expansion, name);
  const { data, error } = await supabase
    .from("custom_value_sets")
    // `system` can legitimately be null even though the generated Insert type marks it
    // required — the same cast ValueSetLibrary.tsx needs for this insert.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .insert(insert as any)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const id = String((data as { id?: string } | null)?.id ?? "");
  if (!id) throw new Error("Import succeeded but no value set id was returned.");
  return { id, name: insert.name, codeCount: insert.codes.length };
}

/** Compare a packet's code list with what VSAC actually expanded to. Codes only; order ignored. */
export function diffCodeSets(
  packetCodes: Array<{ code: string }>,
  expansionCodes: Array<{ code?: string | null }>,
): { onlyInPacket: string[]; onlyInVsac: string[]; shared: number } {
  const a = new Set(packetCodes.map((c) => String(c.code).trim()).filter(Boolean));
  const b = new Set(expansionCodes.map((c) => String(c.code ?? "").trim()).filter(Boolean));
  const onlyInPacket = [...a].filter((c) => !b.has(c));
  const onlyInVsac = [...b].filter((c) => !a.has(c));
  return { onlyInPacket, onlyInVsac, shared: [...a].filter((c) => b.has(c)).length };
}
