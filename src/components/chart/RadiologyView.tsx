import { useState } from "react";
import { FlagText } from "@/components/chart/badges";
import { useChart, useMinuteClock } from "@/components/chart/chart-context";
import { DataGate } from "@/components/chart/DataGate";
import { ListReader, ListRow, ReaderHead } from "@/components/chart/ListReader";
import { testStatus } from "@/components/chart/logic/orders";
import { isCriticalImaging } from "@/components/chart/logic/timeline";
import type { RadRow } from "@/components/chart/types";
import { Section } from "@/components/chart/WidgetHeader";
import { formatCellTime, formatDateTime } from "@/lib/format";

const examTime = (r: RadRow) => r.resulted_at ?? r.ordered_at ?? r.created_at;
const isRead = (r: RadRow) => testStatus(r.status) === "Final" && !!(r.impression || r.report_text);

/** The studies on the left and the report of the chosen one on the right. */
export function RadiologyView() {
  const { imaging } = useChart();
  const now = useMinuteClock();
  const [id, setId] = useState<string | null>(null);
  return (
    <Section title="Imaging">
      <DataGate data={imaging} what="Imaging" empty="No imaging has been ordered for this patient.">
        {(rows) => {
          const current = rows.find((r) => r.id === id) ?? rows[0];
          return (
            <ListReader
              label="Imaging studies"
              chosen={current.id}
              readerLabel="Imaging report"
              list={rows.map((r) => (
                <ListRow
                  key={r.id}
                  current={r.id === current.id}
                  onChoose={() => setId(r.id)}
                  title={r.exam_type ?? "Exam not recorded"}
                  end={formatCellTime(examTime(r), now)}
                  detail={
                    <>
                      {isRead(r) ? "Final" : waitingText(r)}
                      {r.requested_by && ` · ${r.requested_by}`}{" "}
                      {isRead(r) && isCriticalImaging(r) && <FlagText flag="critical" />}
                    </>
                  }
                  tone={isRead(r) && isCriticalImaging(r) ? "critical" : undefined}
                />
              ))}
              reader={<Report exam={current} />}
              print={rows.map((r) => (
                <Report key={r.id} exam={r} />
              ))}
            />
          );
        }}
      </DataGate>
    </Section>
  );
}

/** A study can be marked as reported before any text has arrived. */
const waitingText = (r: RadRow) =>
  testStatus(r.status) === "Final" ? "Report not on file" : `${testStatus(r.status)}, not read yet`;

function Report({ exam: r }: { exam: RadRow }) {
  return (
    <article className="text-sm text-ink">
      <ReaderHead title={r.exam_type ?? "Exam not recorded"}>
        {[
          [r.modality, r.body_part].filter(Boolean).join(", "),
          `Ordered by ${r.requested_by ?? "not recorded"}, ${formatDateTime(r.ordered_at ?? r.created_at)}`,
          r.resulted_at && `Reported ${formatDateTime(r.resulted_at)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </ReaderHead>
      {!isRead(r) ? (
        <p className="text-ink-2">
          {testStatus(r.status) === "Final"
            ? "This study is marked as reported, but no report text is on file."
            : "Waiting for the radiologist to read this study."}
        </p>
      ) : (
        <div className="max-w-[75ch] space-y-3">
          {isCriticalImaging(r) && <FlagText flag="critical" />}
          {r.impression && (
            <div>
              <h4 className="text-xs font-semibold text-ink-2">Impression</h4>
              <p className="whitespace-pre-wrap font-semibold">{r.impression}</p>
            </div>
          )}
          {r.report_text && (
            <div>
              <h4 className="text-xs font-semibold text-ink-2">Findings</h4>
              <p className="whitespace-pre-wrap">{r.report_text}</p>
            </div>
          )}
          {r.image_url && (
            <a
              href={r.image_url}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-fit border border-line"
              title="Open the image in a new tab"
            >
              <img
                src={r.image_url}
                alt={`Image: ${r.exam_type ?? "imaging"}`}
                className="max-h-80 object-contain"
                loading="lazy"
              />
            </a>
          )}
        </div>
      )}
    </article>
  );
}
