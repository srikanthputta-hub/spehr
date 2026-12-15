/**
 * The tidied board: summary tiles with counts, the vs agent's "To author" list intact, and a long Authored list
 * trimmed to the newest eight behind "Show all". Rendered server-side (no DOM), like the sibling board tests.
 */
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: () => undefined, from: () => ({}) },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...rest }: { children?: ReactNode }) => (
    <a {...(rest as object)}>{children}</a>
  ),
}));

import { BoardLists } from "./AuthoringBoard";
import { normalizePacket } from "@/lib/vsac-packets";
import { revisionPacket } from "@/lib/test-support/revision-packet";

const html = (n: ReactNode) => renderToStaticMarkup(<>{n}</>);
const packet = (i: number, over: Record<string, unknown>) =>
  normalizePacket({
    ...(revisionPacket() as unknown as Record<string, unknown>),
    id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
    slug: `set-${i}`,
    title: `Set ${i}`,
    consumer_ref: { dependency_names: [], dependency_ids: ["d"], files: [] },
    ...over,
  });

describe("board layout", () => {
  const authored = Array.from({ length: 12 }, (_, i) =>
    packet(i + 1, {
      status: "bound",
      authored_by: "SPEHR Author",
      authored_at: `2026-12-${String(1 + i).padStart(2, "0")}T10:00:00Z`,
    }),
  );
  const todo = packet(50, {
    status: "ready_to_author",
    verification_status: "passed",
    title: "Needs authoring",
  });

  it("shows a tile per section with its count, and only tiles it has counts for", () => {
    const withCounts = html(
      <BoardLists packets={[...authored, todo]} counts={{ wire: 7, retire: 3 }} />,
    );
    for (const id of ["to-author", "to-retire", "to-wire", "authored"])
      expect(withCounts).toContain(`data-testid="tile-${id}"`);
    expect(withCounts).toMatch(/To retire<\/div><div[^>]*>3</);
    expect(withCounts).toMatch(/To wire<\/div><div[^>]*>7</);
    const without = html(<BoardLists packets={[...authored, todo]} />);
    expect(without).toContain('data-testid="tile-to-author"');
    expect(without).not.toContain('data-testid="tile-to-retire"');
  });

  it("keeps the To author row and its test id for the vs agent", () => {
    const out = html(<BoardLists packets={[...authored, todo]} />);
    expect(out).toContain('data-testid="to-author-row-set-50"');
    expect(out).toContain("Needs authoring");
  });

  it("lists the newest eight authored sets and offers the rest behind Show all", () => {
    const out = html(<BoardLists packets={[...authored, todo]} />);
    expect(out).toContain('data-testid="authored-row-set-12"');
    expect(out).toContain('data-testid="authored-row-set-5"');
    expect(out).not.toContain('data-testid="authored-row-set-4"');
    expect(out).toContain("Show all (4 more authored sets)");
  });

  it("opens the Authored card by default only when it is short", () => {
    const short = html(<BoardLists packets={authored.slice(0, 3)} />);
    expect(short).toMatch(/<details id="authored"[^>]* open=""/);
    const long = html(<BoardLists packets={authored} />);
    expect(long).not.toMatch(/<details id="authored"[^>]* open=""/);
  });
});
