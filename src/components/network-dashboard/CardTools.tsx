import { useContext, type ReactNode } from "react";
import { Download, Table2 } from "lucide-react";
import {
  cellText,
  csvFileName,
  downloadCsv,
  ExportContext,
  type ExportScope,
  type TableData,
} from "./export";

const tool =
  "grid h-6 w-6 place-items-center rounded text-nd-ink-2 hover:bg-nd-hover hover:text-nd-ink aria-pressed:bg-nd-mark-soft aria-pressed:text-nd-ink";

/** "View as table" and "Download CSV", for one card. Hidden on the wall display. */
export function CardTools({
  title,
  table,
  shown,
  onToggle,
}: {
  title: string;
  table: TableData;
  shown: boolean;
  onToggle: () => void;
}) {
  const scope = useContext(ExportContext);
  return (
    <div className="nd-tools flex flex-none gap-0.5">
      <button
        type="button"
        className={tool}
        aria-pressed={shown}
        aria-label={`View as table: ${title}`}
        title="View as table"
        onClick={onToggle}
      >
        <Table2 className="h-[15px] w-[15px]" aria-hidden />
      </button>
      <DownloadButton title={title} table={table} scope={scope} />
    </div>
  );
}

export function DownloadButton({
  title,
  table,
  scope,
}: {
  title: string;
  table: TableData;
  scope: ExportScope;
}) {
  return (
    <button
      type="button"
      className={tool}
      aria-label={`Download CSV: ${title}`}
      title="Download CSV"
      onClick={() => downloadCsv(csvFileName(title, scope), table)}
    >
      <Download className="h-[15px] w-[15px]" aria-hidden />
    </button>
  );
}

/** The numbers of a visual. `hidden` keeps it for screen readers while the chart is on show. */
export function DataTable({
  title,
  table,
  hidden = false,
}: {
  title: string;
  table: TableData;
  hidden?: boolean;
}) {
  const line = "border-b border-nd-line px-2.5 py-1.5";
  const body: ReactNode = (
    <table className="w-full text-[max(0.78125rem,11px)] tabular-nums">
      <caption className="sr-only">{title}, as a table</caption>
      <thead>
        <tr>
          {table.head.map((h, i) => (
            <th
              key={h}
              scope="col"
              className={`sticky top-0 border-b border-nd-line-2 bg-nd-card px-2.5 py-1.5 text-xs font-medium text-nd-ink-2 ${i ? "text-right" : "pl-0 text-left"}`}
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((r, n) => (
          <tr key={n}>
            {r.map((c, i) =>
              i ? (
                <td key={i} className={`${line} text-right`}>
                  {cellText(c)}
                </td>
              ) : (
                <th key={i} scope="row" className={`${line} pl-0 text-left font-medium`}>
                  {cellText(c)}
                </th>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
  return hidden ? (
    <div className="sr-only">{body}</div>
  ) : (
    <div
      className="relative max-h-[380px] overflow-auto"
      tabIndex={0}
      role="region"
      aria-label={`${title}, table`}
    >
      {body}
    </div>
  );
}
