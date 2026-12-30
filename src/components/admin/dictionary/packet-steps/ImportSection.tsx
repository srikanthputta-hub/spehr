import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { type VsacExpansionResult } from "@/lib/value-set-registry";
import {
  diffCodeSets,
  fetchVsacExpansion,
  findValueSetByOid,
  importVsacExpansion,
  type ExistingValueSet,
} from "@/lib/vsac-import";
import { STATUS_LABELS, packetLinkImport } from "@/lib/vsac-packets";
import { btnNeutral, btnPrimary } from "../packet-ui";
import { SubSection, type SectionProps } from "./step-ui";

export function ImportSection({ packet, actor, busy, run }: SectionProps) {
  const [expansion, setExpansion] = useState<VsacExpansionResult | null>(null);
  const [existing, setExisting] = useState<ExistingValueSet | null>(null);
  const [fetching, setFetching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the value set was created but linking it to the packet failed, so retry never re-imports.
  const [pendingLink, setPendingLink] = useState<{ id: string; name: string } | null>(null);

  // A different OID means a different expansion.
  useEffect(() => {
    setExpansion(null);
    setExisting(null);
    setError(null);
    setPendingLink(null);
  }, [packet.vsac_oid]);

  const eligible =
    packet.status === "published" && !!packet.vsac_oid && !packet.custom_value_set_id;
  const reason = packet.custom_value_set_id
    ? "A value set is already linked to this packet."
    : packet.status !== "published"
      ? `Import is available once the packet is Published (it is ${STATUS_LABELS[packet.status]}).`
      : !packet.vsac_oid
        ? "Record the VSAC OID first (section 3)."
        : null;

  const diff = useMemo(
    () => (expansion ? diffCodeSets(packet.codes, expansion.codes) : null),
    [expansion, packet.codes],
  );

  const doFetch = async () => {
    if (!packet.vsac_oid) return;
    setFetching(true);
    setError(null);
    setExpansion(null);
    setExisting(null);
    try {
      const [exp, dup] = await Promise.all([
        fetchVsacExpansion(packet.vsac_oid),
        findValueSetByOid(packet.vsac_oid),
      ]);
      setExpansion(exp);
      setExisting(dup);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFetching(false);
    }
  };

  const link = (id: string, name: string) =>
    run(
      "link-import",
      () => packetLinkImport({ packetId: packet.id, valueSetId: id, actor }),
      `Linked value set “${name}” to this packet.`,
    ).then((ok) => {
      if (ok) setPendingLink(null);
      else setPendingLink({ id, name });
    });

  const doImport = async () => {
    if (!expansion) return;
    setImporting(true);
    setError(null);
    try {
      const created = await importVsacExpansion(
        expansion,
        expansion.title || expansion.name || packet.title,
      );
      toast.success(`Imported “${created.name}” (${created.codeCount} codes) as a draft.`);
      await link(created.id, created.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  return (
    <SubSection
      id="import"
      title="4. Import by OID"
      intro="Reads the published value set from VSAC (read-only), checks it against this packet, and imports it into the Value Set Library as a draft. Importing does not bind it to any consumer."
    >
      {packet.custom_value_set_id && (
        <p className="text-sm text-success" data-testid="import-linked">
          Linked value set id:{" "}
          <span className="tabular-nums break-all">{packet.custom_value_set_id}</span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnNeutral}
          disabled={!eligible || fetching || busy !== null}
          onClick={() => void doFetch()}
        >
          {fetching ? "Fetching from VSAC…" : "Fetch from VSAC by OID (read-only)"}
        </button>
        <span className="text-xs text-ink-2" data-testid="import-hint">
          {reason ?? (packet.vsac_oid ? `OID ${packet.vsac_oid}` : "")}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-sm text-critical" data-testid="import-error">
          {error}
        </p>
      )}
      {expansion && diff && (
        <div
          className="space-y-2 border border-line bg-surface p-2 text-sm"
          data-testid="import-preview"
        >
          <p className="break-words">
            <strong>{expansion.title || expansion.name || expansion.oid}</strong>
            {expansion.publisher ? ` · publisher ${expansion.publisher}` : ""} ·{" "}
            {expansion.codes.length} code{expansion.codes.length === 1 ? "" : "s"} in VSAC ·{" "}
            {packet.codes.length} in this packet
          </p>
          {diff.onlyInPacket.length === 0 && diff.onlyInVsac.length === 0 ? (
            <p className="text-success" data-testid="import-diff-match">
              The codes in VSAC match the packet exactly ({diff.shared} shared).
            </p>
          ) : (
            <div
              className="space-y-1 border-l-2 border-warning bg-warning-soft p-2"
              data-testid="import-diff-mismatch"
            >
              <p className="font-semibold">
                The VSAC expansion and this packet differ. Review before importing.
              </p>
              {diff.onlyInPacket.length > 0 && (
                <p className="break-words">
                  In the packet but not in VSAC ({diff.onlyInPacket.length}):{" "}
                  <span className="tabular-nums">{diff.onlyInPacket.join(", ")}</span>
                </p>
              )}
              {diff.onlyInVsac.length > 0 && (
                <p className="break-words">
                  In VSAC but not in the packet ({diff.onlyInVsac.length}):{" "}
                  <span className="tabular-nums">{diff.onlyInVsac.join(", ")}</span>
                </p>
              )}
            </div>
          )}
          {existing ? (
            <div className="space-y-1" data-testid="import-existing">
              <p className="text-ink-2">
                A value set already exists for this OID: <strong>{existing.name}</strong> (
                {existing.status}
                ). To avoid a duplicate, link that one.
              </p>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy !== null}
                onClick={() => void link(existing.id, existing.name)}
              >
                Link the existing value set to this packet
              </button>
            </div>
          ) : (
            <button
              type="button"
              className={btnPrimary}
              disabled={importing || busy !== null || !eligible}
              onClick={() => void doImport()}
            >
              {importing ? "Importing…" : "Import as draft and link to this packet"}
            </button>
          )}
        </div>
      )}
      {pendingLink && (
        <div
          role="alert"
          className="space-y-1 border-l-2 border-warning bg-warning-soft p-2 text-sm text-ink"
        >
          <p>
            The value set “{pendingLink.name}” exists in the Value Set Library but could not be
            linked to this packet. Retry the link; do not import again.
          </p>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy !== null}
            onClick={() => void link(pendingLink.id, pendingLink.name)}
          >
            Retry linking “{pendingLink.name}”
          </button>
        </div>
      )}
    </SubSection>
  );
}
