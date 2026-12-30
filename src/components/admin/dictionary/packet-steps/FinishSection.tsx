import { useEffect, useState } from "react";
import { toast } from "sonner";
import { finishInSpehr, type FinishStep } from "@/lib/vsac-finish";
import { type VsacPacket } from "@/lib/vsac-packets";
import { btnPrimary, inputCls } from "../packet-ui";
import { Field, SubSection } from "./step-ui";

const FINISH_LABELS: Record<FinishStep, string> = {
  submitted: "Recorded: submitted for steward review",
  result: "Recorded the VSAC result",
  published: "Recorded: published in VSAC",
  "imported-draft": "Imported from VSAC as a draft",
  linked: "Linked the import to this packet",
  "marked-imported": "Marked imported",
  "library-published": "Published in the Value Set Library",
  "use-linked": "Wired its use (what the consumer does with it)",
  bound: "Bound the consumers that were waiting",
  "marked-bound": "Marked bound: it is in use",
};

export function FinishSection({
  packet,
  actor,
  onPacket,
}: {
  packet: VsacPacket;
  actor: string;
  onPacket: (next: VsacPacket) => void;
}) {
  const [oid, setOid] = useState(packet.vsac_oid ?? "");
  const [version, setVersion] = useState(packet.vsac_version ?? "");
  const [steward, setSteward] = useState(packet.vsac_steward ?? "");
  const [author, setAuthor] = useState(packet.authored_by ?? "");
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<FinishStep[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setOid(packet.vsac_oid ?? "");
    setVersion(packet.vsac_version ?? "");
  }, [packet.vsac_oid, packet.vsac_version]);

  const eligible = ["authoring_in_vsac", "submitted_for_steward", "published", "imported"].includes(
    packet.status,
  );
  if (packet.status === "bound") {
    return (
      <p className="text-sm text-success" data-testid="finish-done">
        Finished: this value set is imported, published in the library and bound to its consumers.
      </p>
    );
  }
  if (!eligible) return null;

  const go = async () => {
    setRunning(true);
    setError(null);
    setDone([]);
    try {
      const final = await finishInSpehr({
        packet,
        oid,
        version,
        steward,
        author,
        actor,
        onProgress: (step, next) => {
          setDone((d) => [...d, step]);
          onPacket(next);
        },
      });
      onPacket(final);
      toast.success("Finished: the value set is imported, published and bound.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <SubSection
      id="finish"
      title="Finish in SPEHR"
      intro="After the value set is published in VSAC: enter the OID VSAC assigned and click once. SPEHR records the result, imports it by OID, publishes it in the Value Set Library and binds the consumers that were waiting for it. If a step fails, fix the cause and click again: it resumes where it stopped."
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="OID from VSAC">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={oid}
              onChange={(e) => setOid(e.target.value)}
              placeholder="2.16.840.1.113762.1.4.1300.53"
              data-testid="finish-oid"
            />
          )}
        </Field>
        <Field label="Version (optional)">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              data-testid="finish-version"
            />
          )}
        </Field>
        <Field label="VSAC steward (optional; blank is recorded as VSAC)">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={steward}
              onChange={(e) => setSteward(e.target.value)}
            />
          )}
        </Field>
        <Field label="VSAC author (optional; blank is recorded as you)">
          {(id) => (
            <input
              id={id}
              className={inputCls}
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnPrimary}
          disabled={running || oid.trim() === ""}
          onClick={() => void go()}
          data-testid="finish-go"
        >
          {running ? "Finishing…" : "Finish: import, publish and bind"}
        </button>
        <span className="text-xs text-ink-2">Recording as {actor}.</span>
      </div>
      {done.length > 0 && (
        <ol
          className="list-decimal space-y-0.5 pl-5 text-xs text-success"
          data-testid="finish-steps"
        >
          {done.map((d) => (
            <li key={d}>{FINISH_LABELS[d]}</li>
          ))}
        </ol>
      )}
      {error && (
        <p role="alert" className="text-sm text-critical" data-testid="finish-error">
          {error}
        </p>
      )}
    </SubSection>
  );
}
