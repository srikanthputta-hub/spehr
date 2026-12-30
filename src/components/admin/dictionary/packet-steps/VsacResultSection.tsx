import { useEffect, useState } from "react";
import { isValidVsacOid } from "@/lib/value-set-registry";
import { STATUS_LABELS, packetRecordVsacResult } from "@/lib/vsac-packets";
import { btnNeutral, btnPrimary, inputCls } from "../packet-ui";
import { Field, SubSection, type SectionProps } from "./step-ui";

export function VsacResultSection({ packet, actor, busy, run }: SectionProps) {
  const [oid, setOid] = useState(packet.vsac_oid ?? "");
  const [version, setVersion] = useState(packet.vsac_version ?? "");
  const [steward, setSteward] = useState(packet.vsac_steward ?? "");
  const [author, setAuthor] = useState(packet.authored_by ?? "");
  useEffect(() => {
    setOid(packet.vsac_oid ?? "");
    setVersion(packet.vsac_version ?? "");
    setSteward(packet.vsac_steward ?? "");
    setAuthor(packet.authored_by ?? "");
  }, [packet.vsac_oid, packet.vsac_version, packet.vsac_steward, packet.authored_by]);

  const editable =
    packet.status === "authoring_in_vsac" || packet.status === "submitted_for_steward";
  const oidOk = isValidVsacOid(oid.trim());
  const same =
    steward.trim() !== "" && steward.trim().toLowerCase() === author.trim().toLowerCase();
  const reason = !editable
    ? `The VSAC result can only be recorded while the packet is Authoring in VSAC or Submitted for steward (it is ${STATUS_LABELS[packet.status]}).`
    : oid.trim() === ""
      ? "Enter the OID that VSAC assigned."
      : !oidOk
        ? "That is not a valid OID. Expected dot-separated numbers, for example 2.16.840.1.113762.1.4.1200.1."
        : null;
  const key = "vsac-result";

  return (
    <SubSection
      id="vsac-result"
      title="3. Record the VSAC result"
      intro="Copy these from the VSAC Authoring Tool after VSAC assigns them. Author and steward must be different people for the packet to be marked published."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="VSAC OID">
          {(id) => (
            <input
              id={id}
              type="text"
              className={`${inputCls} tabular-nums`}
              value={oid}
              onChange={(e) => setOid(e.target.value)}
              disabled={!editable}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="VSAC version">
          {(id) => (
            <input
              id={id}
              type="text"
              className={inputCls}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              disabled={!editable}
            />
          )}
        </Field>
        <Field label="VSAC steward (who approved and published it in VSAC)">
          {(id) => (
            <input
              id={id}
              type="text"
              className={inputCls}
              value={steward}
              onChange={(e) => setSteward(e.target.value)}
              disabled={!editable}
            />
          )}
        </Field>
        <Field label="Authored by (who authored it in VSAC)">
          {(id) => (
            <div className="flex gap-2">
              <input
                id={id}
                type="text"
                className={inputCls}
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                disabled={!editable}
              />
              <button
                type="button"
                className={btnNeutral}
                disabled={!editable}
                onClick={() => setAuthor(actor)}
              >
                Use {actor}
              </button>
            </div>
          )}
        </Field>
      </div>
      {same && (
        <p
          role="alert"
          className="text-xs font-semibold text-critical"
          data-testid="same-person-warning"
        >
          Author and steward are the same name. VSAC requires a different person to approve, so the
          packet cannot be marked published until they differ, unless a single operator does both in
          the test phase: then put a note starting &quot;single operator:&quot; in the status note.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={!!reason || busy !== null}
          onClick={() =>
            void run(
              key,
              () =>
                packetRecordVsacResult({
                  packetId: packet.id,
                  oid,
                  version,
                  steward,
                  author,
                  actor,
                }),
              "VSAC result recorded.",
            )
          }
        >
          {busy === key ? "Saving…" : "Record VSAC result"}
        </button>
        <span className="text-xs text-ink-2" data-testid="vsac-result-hint">
          {reason ?? `Will be recorded as ${actor}.`}
        </span>
      </div>
    </SubSection>
  );
}
