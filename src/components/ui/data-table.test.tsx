import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataTable, type DataTableProps } from "@/components/ui/data-table";

type Bed = { id: string };
const html = (props: Partial<DataTableProps<Bed>>) =>
  renderToStaticMarkup(
    <DataTable<Bed>
      id="beds"
      label="Beds"
      columns={[{ id: "bed", header: "Bed", value: (b) => b.id }]}
      rows={[]}
      rowKey={(b) => b.id}
      empty="No beds."
      toolbar={<input aria-label="Search beds" />}
      onRetry={() => {}}
      {...props}
    />,
  );
const ERROR = "The beds could not be loaded.";

describe("a table that could not be read", () => {
  it("shows its toolbar and the message without rows, and no table", () => {
    const out = html({ error: ERROR });
    expect(out).toContain("Retry");
    expect(out).not.toContain("<table");
    expect(out).not.toContain("No beds.");
    expect(out.indexOf("Search beds")).toBeGreaterThan(-1);
    expect(out.indexOf("Search beds")).toBeLessThan(out.indexOf(ERROR));
  });

  it("keeps older rows under the message", () => {
    const out = html({ error: ERROR, rows: [{ id: "101-A" }] });
    expect(out).toContain("101-A");
    expect(out).toContain("Retry");
    expect(out.indexOf(ERROR)).toBeGreaterThan(-1);
    expect(out.indexOf(ERROR)).toBeLessThan(out.indexOf("<table"));
  });

  it("without an error an empty table still has its headings and says what is empty", () => {
    const out = html({});
    expect(out).toContain("<table");
    expect(out).toContain("No beds.");
  });
});
