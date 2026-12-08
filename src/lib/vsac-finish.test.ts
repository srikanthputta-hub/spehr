/**
 * "Finish in SPEHR": one action runs every remaining step in order, resumes where the packet is, and stops with a clear
 * error without repeating a step.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let libraryStatus = "draft";
let existingVs: { id: string; name: string; status: string } | null = null;

type P = {
  id: string;
  status: string;
  title: string;
  vsac_oid: string | null;
  vsac_version: string | null;
  vsac_steward: string | null;
  authored_by: string | null;
  custom_value_set_id: string | null;
  bound_dependency_ids: string[];
  consumer_ref: { dependency_ids?: string[] };
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { status: libraryStatus, change_history: [] },
            error: null,
          }),
        }),
      }),
      update: () => ({
        eq: async () => {
          calls.push("library:publish");
          libraryStatus = "published";
          return { error: null };
        },
      }),
    }),
  },
}));
vi.mock("@/lib/value-set-registry", () => ({
  isValidVsacOid: (s: string) => /^[0-9]+(\.[0-9]+)+$/.test(s),
}));
vi.mock("@/lib/vsac-import", () => ({
  fetchVsacExpansion: async (oid: string) => {
    calls.push("vsac:fetch");
    return { oid, title: "GERD", name: "GERD", codes: [{ code: "1" }] };
  },
  findValueSetByOid: async () => existingVs,
  importVsacExpansion: async () => {
    calls.push("import");
    return { id: "vs-1", name: "GERD", codeCount: 1 };
  },
}));
vi.mock("@/lib/vsac-packets", () => ({
  packetTransition: async (a: { to: string; note?: string }) => {
    calls.push(`to:${a.to}${a.note?.startsWith("single operator:") ? ":single" : ""}`);
    cur = { ...cur, status: a.to };
    return cur;
  },
  packetRecordVsacResult: async (a: {
    oid: string;
    version: string | null;
    steward: string;
    author: string;
  }) => {
    calls.push(`result:${a.steward}/${a.author}`);
    cur = {
      ...cur,
      vsac_oid: a.oid,
      vsac_version: a.version,
      vsac_steward: a.steward,
      authored_by: a.author,
    };
    return cur;
  },
  packetLinkImport: async (a: { valueSetId: string }) => {
    calls.push("link-import");
    cur = { ...cur, custom_value_set_id: a.valueSetId };
    return cur;
  },
  packetLinkBinding: async (a: { dependencyIds: string[] }) => {
    calls.push(`bind:${a.dependencyIds.length}`);
    cur = { ...cur, bound_dependency_ids: a.dependencyIds };
    return cur;
  },
}));

import { finishInSpehr } from "./vsac-finish";

let cur: P;
const packet = (over: Partial<P> = {}): P => ({
  id: "p1",
  status: "authoring_in_vsac",
  title: "GERD",
  vsac_oid: null,
  vsac_version: null,
  vsac_steward: null,
  authored_by: null,
  custom_value_set_id: null,
  bound_dependency_ids: [],
  consumer_ref: { dependency_ids: ["d1", "d2"] },
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  libraryStatus = "draft";
  existingVs = null;
  cur = packet();
});

describe("finishInSpehr", () => {
  it("runs every step in order from Authoring in VSAC to Bound", async () => {
    const done = await finishInSpehr({
      packet: cur as never,
      oid: "2.16.840.1.113762.1.4.1300.53",
      version: "20261208",
      steward: "VSAC steward",
      author: "vs agent",
      actor: "vs agent (Claude)",
    });
    expect(done.status).toBe("bound");
    expect(calls).toEqual([
      "to:submitted_for_steward",
      "result:VSAC steward/vs agent",
      "to:published",
      "vsac:fetch",
      "import",
      "link-import",
      "to:imported",
      "library:publish",
      "bind:2",
      "to:bound",
    ]);
  });

  it("records the single-operator note when author and steward are the same name", async () => {
    await finishInSpehr({
      packet: cur as never,
      oid: "2.16.840.1.113762.1.4.1300.53",
      steward: "Same Person",
      author: "same person",
      actor: "vs agent (Claude)",
    });
    expect(calls).toContain("to:published:single");
  });

  it("resumes from Imported without repeating anything", async () => {
    cur = packet({
      status: "imported",
      vsac_oid: "2.16.840.1.113762.1.4.1300.53",
      custom_value_set_id: "vs-1",
    });
    await finishInSpehr({ packet: cur as never, actor: "a" });
    expect(calls).toEqual(["library:publish", "bind:2", "to:bound"]);
  });

  it("links an existing library value set instead of importing a duplicate", async () => {
    existingVs = { id: "vs-existing", name: "GERD", status: "draft" };
    cur = packet({
      status: "published",
      vsac_oid: "2.16.840.1.113762.1.4.1300.53",
      vsac_steward: "s",
      authored_by: "a",
    });
    await finishInSpehr({ packet: cur as never, actor: "a" });
    expect(calls).not.toContain("import");
    expect(calls).toContain("link-import");
    expect(cur.custom_value_set_id).toBe("vs-existing");
  });

  it("refuses without a valid OID and before the value set is authored", async () => {
    await expect(finishInSpehr({ packet: cur as never, oid: "nope", actor: "a" })).rejects.toThrow(
      /OID/,
    );
    cur = packet({ status: "ready_to_author" });
    await expect(
      finishInSpehr({ packet: cur as never, oid: "2.16.840.1.113762.1.4.1300.53", actor: "a" }),
    ).rejects.toThrow(/Author the value set in VSAC first/);
  });

  it("records a no-consumer note when nothing was waiting, then finishes", async () => {
    cur = packet({
      status: "imported",
      vsac_oid: "2.16.840.1.113762.1.4.1300.53",
      custom_value_set_id: "vs-1",
      consumer_ref: {},
    });
    const done = await finishInSpehr({ packet: cur as never, actor: "a" });
    expect(done.status).toBe("bound");
    expect(calls).toEqual(["library:publish", "bind:0", "to:bound"]);
  });
});
