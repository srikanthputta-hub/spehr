/**
 * "Finish in SPEHR": one action runs every remaining step in order, resumes where the packet is, and stops with a clear
 * error without repeating a step.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let libraryStatus = "draft";
let existingVs: { id: string; name: string; status: string } | null = null;
let rpcArgs: Array<{ fn: string; args: Record<string, unknown> }> = [];
let rpcResult: { data: unknown; error: unknown } = { data: "dep-use", error: null };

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
  consumer_ref: { dependency_ids?: string[]; use?: unknown };
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push(`rpc:${fn}`);
      rpcArgs.push({ fn, args });
      return rpcResult;
    },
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

import { finishInSpehr, readUseSpec, useSpecFromRequirement } from "./vsac-finish";
import { makeUseSpec } from "../../supabase/functions/_shared/value-set-uses";

let cur: P;
const chip = {
  use_type: "chart_chip",
  consumer: "Patient Condition Flags",
  value_set_name: "Asthma",
  config: { label: "Asthma", title: "Asthma", order: 90 },
};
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
  rpcArgs = [];
  rpcResult = { data: "dep-use", error: null };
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

  it("wires the packet's use (uses row + dependency) and binds that dependency with the others", async () => {
    cur = packet({
      status: "imported",
      vsac_oid: "2.16.840.1.113762.1.4.1300.53",
      custom_value_set_id: "vs-1",
      consumer_ref: { dependency_ids: ["d1"], use: chip },
    });
    const done = await finishInSpehr({ packet: cur as never, actor: "a" });
    expect(done.status).toBe("bound");
    expect(calls).toEqual(["library:publish", "rpc:packet_link_use", "bind:2", "to:bound"]);
    expect(rpcArgs[0].args).toMatchObject({ p_packet_id: "p1", p_use: chip, p_actor: "a" });
    expect(done.bound_dependency_ids).toEqual(["d1", "dep-use"]);
  });

  it("a use on a packet with no other consumer still binds (no 'no consumer' note)", async () => {
    cur = packet({
      status: "imported",
      vsac_oid: "2.16.840.1.113762.1.4.1300.53",
      custom_value_set_id: "vs-1",
      consumer_ref: { use: chip },
    });
    await finishInSpehr({ packet: cur as never, actor: "a" });
    expect(calls).toEqual(["library:publish", "rpc:packet_link_use", "bind:1", "to:bound"]);
  });

  it("refuses a malformed use before taking any step", async () => {
    cur = packet({ consumer_ref: { use: { ...chip, config: { label: "" } } } });
    await expect(
      finishInSpehr({ packet: cur as never, oid: "2.16.840.1.113762.1.4.1300.53", actor: "a" }),
    ).rejects.toThrow(/use is not valid: chart_chip.label/);
    expect(calls).toEqual([]);
  });

  it("stops (resumably) when the database refuses the use", async () => {
    rpcResult = { data: null, error: { message: "use config is not valid for chart_chip" } };
    cur = packet({
      status: "imported",
      vsac_oid: "2.16.840.1.113762.1.4.1300.53",
      custom_value_set_id: "vs-1",
      consumer_ref: { use: chip },
    });
    await expect(finishInSpehr({ packet: cur as never, actor: "a" })).rejects.toThrow(
      /not valid for chart_chip/,
    );
    expect(cur.status).toBe("imported");
  });
});

describe("useSpecFromRequirement / makeUseSpec", () => {
  it("reads a valid use, ignores a missing one, and explains a malformed one", () => {
    expect(useSpecFromRequirement).toBe(readUseSpec);
    expect(readUseSpec({ use: { ...chip, enabled: false } }).spec).toEqual(chip);
    expect(readUseSpec({ dependency_ids: ["d1"] })).toEqual({
      spec: null,
      reason: null,
    });
    expect(readUseSpec(null)).toEqual({ spec: null, reason: null });
    expect(readUseSpec({ use: { ...chip, use_type: "billing" } }).reason).toMatch(
      /unknown use_type/,
    );
    expect(readUseSpec({ use: "chip" }).reason).toBe("not an object");
  });

  it("builds a spec the content-authoring side can attach to a packet", () => {
    expect(
      makeUseSpec("order_set_trigger", "CDS Order Sets", "Dyspnea", {
        order_set_id: "acs",
        findings_only: true,
      }),
    ).toEqual({
      use_type: "order_set_trigger",
      consumer: "CDS Order Sets",
      value_set_name: "Dyspnea",
      config: { order_set_id: "acs", findings_only: true },
    });
    expect(
      makeUseSpec("chart_chip", "Patient Condition Flags", "Asthma", {
        label: "far too long label",
        title: "x",
        order: 1,
      }),
    ).toBeNull();
  });
});
