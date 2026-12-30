import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CodeBox } from "@/components/admin/admin-ui";
import { InlineError } from "@/components/common/InlineError";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { downloadJson } from "@/lib/fhir-bundle";
import { formatDateTime } from "@/lib/format";
import {
  hasOldId,
  readBundle,
  scanForDuplicates,
  sendBundle,
  type Bundle,
  type Encounter,
} from "./encounter-bundle";
import { recordSend } from "./send-outcomes";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One admission as it is sent to the FHIR server: its resources, their source text, and a check for old copies. */
export function BundlePane({ encounter }: { encounter: Encounter }) {
  const { mrn } = encounter;
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let current = true;
    setError(null);
    readBundle(encounter).then(
      (b) => current && setBundle(b),
      (e) => current && setError(`Could not read the whole record: ${message(e)}`),
    );
    return () => {
      current = false;
    };
  }, [encounter, attempt]);

  const send = async () => {
    if (!bundle) return;
    setSending(true);
    try {
      await sendBundle(mrn, bundle);
      recordSend(mrn, "ok");
      toast.success(`Record of ${mrn} sent to the FHIR server`);
    } catch (e) {
      recordSend(mrn, "err");
      toast.error(`Record of ${mrn} was not sent`, { description: message(e) });
    } finally {
      setSending(false);
    }
  };

  const copy = () =>
    navigator.clipboard.writeText(JSON.stringify(bundle, null, 2)).then(
      () => toast.success("JSON copied"),
      () => toast.error("Copy failed"),
    );

  return (
    <div>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{encounter.name ?? mrn}</h2>
        <p className="text-xs text-ink-2">
          {mrn}, {encounter.facility_name ?? "facility not recorded"}
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" disabled={!bundle || sending} onClick={() => void send()}>
            {sending ? "Sending…" : "Send to FHIR server"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!bundle}
            onClick={() => downloadJson(`fhir-encounter-${mrn}-${Date.now()}.json`, bundle)}
          >
            Download JSON
          </Button>
          <Button size="sm" variant="outline" disabled={!bundle} onClick={() => void copy()}>
            Copy JSON
          </Button>
        </div>
      </div>
      {error && (
        <div className="p-2">
          <InlineError message={error} onRetry={() => setAttempt((n) => n + 1)} />
        </div>
      )}
      {!bundle && !error && (
        <p role="status" className="px-3 py-3 text-sm text-ink-3">
          Reading the record…
        </p>
      )}
      {bundle && (
        <>
          <DetailSection title={`Resources (${bundle.entry.length})`}>
            <div className="max-h-80 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-surface text-ink-2">
                  <tr>
                    <th scope="col" className="py-0.5 pr-2 font-semibold">
                      Type
                    </th>
                    <th scope="col" className="py-0.5 pr-2 font-semibold">
                      ID
                    </th>
                    <th scope="col" className="py-0.5 font-semibold">
                      Sent as
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {bundle.entry.map((e, i) => (
                    <tr key={i} className="align-top">
                      <td className="border-t border-line py-0.5 pr-2">
                        {e.resource.resourceType}
                      </td>
                      <td className="break-all border-t border-line py-0.5 pr-2">
                        {e.resource.id}
                        {hasOldId(e.resource.id) && (
                          <strong className="text-warning"> Old ID</strong>
                        )}
                      </td>
                      <td className="border-t border-line py-0.5">{e.request.method}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1 text-xs text-ink-3">
              Written {formatDateTime(bundle.timestamp)}. Each resource keeps the same ID every
              time, so sending twice replaces it and never makes a second copy.
            </p>
          </DetailSection>
          <DetailSection title="FHIR R4 transaction bundle">
            <CodeBox text={JSON.stringify(bundle, null, 2)} className="mt-1" />
          </DetailSection>
        </>
      )}
      <DuplicateCheck mrn={mrn} />
    </div>
  );
}

function DuplicateCheck({ mrn }: { mrn: string }) {
  const [state, setState] = useState<
    { scanning: true } | { total: number; old: string[] } | { failed: string } | null
  >(null);

  const scan = async () => {
    setState({ scanning: true });
    try {
      setState(await scanForDuplicates(mrn));
    } catch (e) {
      setState({ failed: message(e) });
    }
  };
  const scanning = !!state && "scanning" in state;

  return (
    <DetailSection title="Duplicates on the server">
      <p className="text-xs text-ink-2">
        Looks for resources of this patient that still have an ID from before IDs were fixed. The
        next background exchange removes them.
      </p>
      <Button
        size="sm"
        variant="outline"
        className="my-1.5"
        disabled={scanning}
        onClick={() => void scan()}
      >
        {scanning ? "Checking…" : "Check for duplicates"}
      </Button>
      {state && !scanning && (
        <p role="status" className="text-xs">
          {"failed" in state ? (
            <span className="text-critical">Could not check: {state.failed}</span>
          ) : "old" in state && state.old.length > 0 ? (
            <span className="text-warning">
              {state.old.length} of {state.total} resources have an old ID:{" "}
              {state.old.slice(0, 5).join(", ")}
              {state.old.length > 5 && ` and ${state.old.length - 5} more`}
            </span>
          ) : (
            "total" in state && `No duplicates among ${state.total} resources.`
          )}
        </p>
      )}
    </DetailSection>
  );
}
