import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { isCriticalImaging } from "@/components/chart/logic/timeline";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { QueuePatient } from "@/hooks/useQueuePatients";
import { DISABLED_MESSAGE } from "@/hooks/useRolePermissions";
import { supabase } from "@/integrations/supabase/client";
import type { AllergyStatus } from "@/lib/allergies";
import { formatDateTime, formatElapsed } from "@/lib/format";
import {
  contrastLabel,
  imagingCodesLine,
  showsContrast,
  statedContrast,
} from "@/lib/imaging-codes";
import { priorityOf } from "@/lib/order-basket";
import { RAD_STATUSES, radOrderState } from "@/lib/order-status";
import { reportSigner } from "@/lib/radiology-reports";
import { Item, PatientSection, PriorityWord } from "./parts";

export interface ImagingOrderRow {
  id: string;
  patient_mrn: string;
  patient_name: string | null;
  requested_by: string | null;
  exam_type: string;
  modality: string | null;
  body_part: string | null;
  clinical_indication: string | null;
  snomed_code: string | null;
  contrast: boolean | null;
  status: string | null;
  priority?: string | null;
  accession_no?: string | null;
  image_url?: string | null;
  impression: string | null;
  report_text: string | null;
  /** The read the simulation has composed for this study, before anybody signs it. */
  pending_report?: string | null;
  pending_impression?: string | null;
  pending_critical?: boolean | null;
  ordered_at: string | null;
  resulted_at: string | null;
  created_at: string | null;
}

export interface ReportDraft {
  findings: string;
  impression: string;
}

/** As the worklists count it: the study was composed as critical, or its report says so. */
export const isCriticalStudy = (o: ImagingOrderRow) => !!o.pending_critical || isCriticalImaging(o);

type Prior = Pick<
  ImagingOrderRow,
  "id" | "exam_type" | "impression" | "report_text" | "resulted_at" | "created_at"
>;
/**
 * The composed report without its impression, which has a field of its own: written twice, the two could disagree. The
 * line after it says that the result was phoned through, which only the radiologist who did it can say.
 */
const composedFindings = (report: string) => report.split(/\n+IMPRESSION:/)[0].trim();

const PRIOR_LIMIT = 5;

/** The patient's other reported studies, newest first: undefined while they are read, null when they could not be. */
function usePriorStudies(order: ImagingOrderRow): Prior[] | null | undefined {
  const [read, setRead] = useState<{ id: string; rows: Prior[] | null }>();
  const { id, patient_mrn } = order;
  useEffect(() => {
    let current = true;
    void supabase
      .from("radiology_orders")
      .select("id, exam_type, impression, report_text, resulted_at, created_at")
      .eq("patient_mrn", patient_mrn)
      .neq("id", id)
      .in("status", [...RAD_STATUSES.resulted])
      .order("resulted_at", { ascending: false, nullsFirst: false })
      .limit(PRIOR_LIMIT + 1)
      .then(({ data, error }) => {
        if (current) setRead({ id, rows: error ? null : data });
      });
    return () => {
      current = false;
    };
  }, [id, patient_mrn]);
  return read?.id === id ? read.rows : undefined;
}

/** One study beside the queue: why it was asked for and what came before it, then the report to write or to read. */
export function ImagingPane({
  order,
  patient,
  allergies,
  draft,
  now,
  busy,
  canSign,
  onDraft,
  onSign,
}: {
  order: ImagingOrderRow;
  patient: QueuePatient | undefined;
  /** Null until they have been read, or when they could not be. */
  allergies: AllergyStatus | null;
  draft: ReportDraft;
  now: number;
  busy: boolean;
  canSign: boolean;
  onDraft: (draft: ReportDraft) => void;
  onSign: () => void;
}) {
  const priors = usePriorStudies(order);
  const waiting = radOrderState(order.status) === "waiting";
  return (
    <>
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-base font-semibold text-ink">{order.exam_type}</h2>
        <p className="mt-0.5 text-xs text-ink-2">
          <PriorityWord priority={order.priority} />
          {priorityOf(order.priority) !== "Routine" && " · "}
          {waiting
            ? `Ordered ${formatDateTime(order.ordered_at)}, waiting ${formatElapsed(order.ordered_at, now)}`
            : `Reported ${formatDateTime(order.resulted_at, { empty: "at a time not recorded" })}`}
          {` · ${order.requested_by || "Orderer not recorded"}`}
        </p>
        {!waiting && isCriticalStudy(order) && (
          <p className="mt-2 border-l-[3px] border-critical pl-2 text-sm">
            <strong className="text-critical">Critical result.</strong> A clinician reads it back
            and acknowledges it on the{" "}
            <Link
              to="/worklists"
              search={{ tab: "critical" }}
              className="text-teal hover:underline"
            >
              clinical worklists
            </Link>
            .
          </p>
        )}
      </div>
      <PatientSection order={order} patient={patient} />
      <DetailSection title="Indication">
        {order.clinical_indication || <span className="text-warning">Not recorded</span>}
      </DetailSection>
      <DetailSection title="Contrast and allergies" data-testid="rad-allergies">
        {showsContrast(order) ? contrastLabel(statedContrast(order)) : "Contrast not recorded"}.{" "}
        <ContrastAllergies status={allergies} />
      </DetailSection>
      <DetailSection title="Prior studies">
        <Priors priors={priors} />
      </DetailSection>
      {waiting ? (
        <ReportForm
          order={order}
          draft={draft}
          busy={busy}
          canSign={canSign}
          onDraft={onDraft}
          onSign={onSign}
        />
      ) : (
        <Report order={order} />
      )}
      <DetailSection title="Study">
        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 gap-y-px">
          <Item name="Accession">{order.accession_no || "Not recorded"}</Item>
          <Item name="Modality">
            {[order.modality, order.body_part].filter(Boolean).join(", ") || "Not recorded"}
          </Item>
          <Item name="Performed">Not recorded</Item>
          <Item name="Images">
            {order.image_url ? (
              <a
                href={order.image_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-teal hover:underline"
              >
                Open the image in a new tab
              </a>
            ) : (
              "None in the simulation"
            )}
          </Item>
          <Item name="Codes">{imagingCodesLine(order)}</Item>
        </dl>
      </DetailSection>
    </>
  );
}

/** An allergy to contrast first and in full; the others follow, because a reaction to anything raises the risk. */
function ContrastAllergies({ status }: { status: AllergyStatus | null }) {
  if (!status) return <span className="text-warning">Allergies not confirmed.</span>;
  if (status.state === "none") return <>No known allergies.</>;
  if (status.state === "unknown")
    return (
      <span className="text-warning">
        Allergies {status.text.toLowerCase()}. Ask before contrast is given: this does not mean
        there are none.
      </span>
    );
  const contrast = status.items.filter((a) => a.type === "Contrast");
  const names = (items: AllergyStatus["items"]) =>
    items.map((a) => (a.reaction ? `${a.name} (${a.reaction})` : a.name)).join(", ");
  return contrast.length > 0 ? (
    <>
      <strong className="text-critical">Contrast allergy: {names(contrast)}.</strong>
      {contrast.length < status.items.length && (
        <> Also allergic to {names(status.items.filter((a) => a.type !== "Contrast"))}.</>
      )}
    </>
  ) : (
    <>No contrast allergy recorded. Allergic to {names(status.items)}.</>
  );
}

function Priors({ priors }: { priors: Prior[] | null | undefined }) {
  if (priors === undefined) return <>Loading…</>;
  if (priors === null) return <span className="text-warning">Could not be read</span>;
  if (priors.length === 0) return <span className="text-ink-2">None on this record</span>;
  return (
    <ul className="space-y-1">
      {priors.slice(0, PRIOR_LIMIT).map((p) => (
        <li key={p.id}>
          <span className="font-semibold">{p.exam_type}</span>{" "}
          <span className="text-ink-2">{formatDateTime(p.resulted_at ?? p.created_at)}</span>
          <span className="block">{p.impression || p.report_text || "No report text"}</span>
        </li>
      ))}
      {priors.length > PRIOR_LIMIT && (
        <li className="text-ink-2">Latest {PRIOR_LIMIT}. Older studies are on the chart.</li>
      )}
    </ul>
  );
}

function ReportForm({
  order,
  draft,
  busy,
  canSign,
  onDraft,
  onSign,
}: {
  order: ImagingOrderRow;
  draft: ReportDraft;
  busy: boolean;
  canSign: boolean;
  onDraft: (draft: ReportDraft) => void;
  onSign: () => void;
}) {
  const composed = order.pending_report || order.pending_impression;
  return (
    <form
      aria-label="Report"
      onSubmit={(e) => {
        e.preventDefault();
        onSign();
      }}
      className="border-b border-line bg-surface-2 px-3 py-2"
    >
      <div className="flex min-h-7 items-center justify-between gap-2">
        <Label htmlFor="rad-findings" className="text-xs font-semibold text-ink-2">
          Findings
        </Label>
        {composed && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !canSign || !!(draft.findings.trim() || draft.impression.trim())}
            title="Fills in the report the simulation has composed for this study, to be read and changed"
            onClick={() =>
              onDraft({
                findings: composedFindings(order.pending_report ?? ""),
                impression: order.pending_impression ?? "",
              })
            }
          >
            Fill in simulated report
          </Button>
        )}
      </div>
      <Textarea
        id="rad-findings"
        value={draft.findings}
        onChange={(e) => onDraft({ ...draft, findings: e.target.value })}
        rows={draft.findings ? 11 : 5}
        className="mt-1 bg-surface shadow-none"
      />
      <Label
        htmlFor="rad-impression"
        required
        className="mt-2 block text-xs font-semibold text-ink-2"
      >
        Impression
      </Label>
      <Textarea
        id="rad-impression"
        required
        value={draft.impression}
        onChange={(e) => onDraft({ ...draft, impression: e.target.value })}
        rows={2}
        aria-describedby="rad-impression-note"
        className="mt-1 min-h-0 bg-surface shadow-none"
      />
      <p id="rad-impression-note" className="mt-1 text-xs text-ink-2">
        An impression that says “critical finding” goes to the critical results on the clinical
        worklists.
      </p>
      <Button
        type="submit"
        size="sm"
        className="mt-2"
        disabled={busy || !canSign || !draft.impression.trim()}
        title={canSign ? "Final: puts the report on the chart" : DISABLED_MESSAGE}
      >
        Sign report
      </Button>
    </form>
  );
}

function Report({ order }: { order: ImagingOrderRow }) {
  const { impression, report_text } = order;
  return (
    <>
      <DetailSection title="Impression">
        <p className="whitespace-pre-wrap font-semibold">
          {impression || <span className="font-normal text-warning">Not recorded</span>}
        </p>
      </DetailSection>
      {report_text && report_text !== impression && (
        <DetailSection title="Report">
          <p className="whitespace-pre-wrap">{report_text}</p>
        </DetailSection>
      )}
      <DetailSection title="Read by">{reportSigner(report_text) ?? "Not recorded"}</DetailSection>
    </>
  );
}
