/**
 * Phase 1b background verification: the deterministic checks and the engine
 * pass, with a MOCKED fetch (no network). The response shapes mocked here are
 * the live ones captured from RxNav on 2026-12-03 (rxcui 1191/1364430/161, an
 * unknown rxcui, version.json). The FHIR and UMLS shapes follow the FHIR R4
 * CodeSystem/$lookup and UTS search specifications and could NOT be fetched
 * from the build sandbox (see the PR): that is why the SNOMED path calibrates
 * the server before trusting any answer, and why those tests pin the
 * fail-safe behaviour (inconclusive, never passed, never a bogus failed).
 */
import { describe, expect, it } from "vitest";
import {
  classifyCodeSystem,
  createSnomedResolver,
  createUmlsResolver,
  makeHttpEnv,
  normalizeDisplay,
  parseFhirLookup,
  redactSecrets,
  UMLS_DESCENDANT_MAX_PAGES,
  umlsCodeSource,
  umlsReleaseOf,
  UMLS_SYSTEMS,
  umlsSabForCodeSystem,
  verifyPacket,
  type FetchLike,
  type PacketForVerification,
  type VerifyContext,
  type VerifyOutcome,
} from "../../supabase/functions/_shared/vsac-packet-verification";
import {
  packetVerificationDue,
  runAutoTerminologistCycle,
  runPacketVerificationPass,
} from "../../supabase/functions/_shared/auto-terminologist-cycle";
import { makeFakeDb, type FakeDb, type Row } from "./test-support/fake-supabase";
import { mockUmls, switchOnUmlsHierarchy, UMLS_KEY } from "./test-support/umls-mock";

/* ---------------- mocked terminology servers ---------------- */

type RxEntry = { status: string; tty?: string; name?: string; suppress?: string };
const json = (status: number, body: unknown) => ({ status, json: async () => body });

function rxnavBody(code: string, e: RxEntry) {
  return {
    hist: {
      rxcuiStatusHistory: {
        metaData: {
          status: e.status,
          source: e.status === "UNKNOWN" ? "NONE" : "RXNORM",
          isCurrent: e.status === "Active" ? "YES" : "NO",
        },
        attributes: {
          rxcui: code,
          name: e.name ?? "",
          tty: e.tty ?? "",
          isMultipleIngredient: "NO",
          isBranded: "NO",
        },
        definitionalFeatures: {},
        pack: {},
        derivedConcepts: {},
      },
    },
    props:
      e.status === "UNKNOWN" || !e.tty
        ? {}
        : {
            properties: {
              rxcui: code,
              name: e.name ?? "",
              synonym: "",
              tty: e.tty,
              language: "ENG",
              suppress: e.suppress ?? "N",
              umlscui: "",
            },
          },
  };
}

function mockFetch(opts: {
  rx?: Record<string, RxEntry>;
  tx?: Record<string, { display: string; inactive?: boolean | "omit" }>;
  txCanary?: "ok" | "404" | "503" | "no-flag";
  umls?: Record<string, string>;
  umlsCanary?: boolean;
  /** $expand totals by root concept (isa/<root>), or a failure mode. */
  expand?: Record<string, number | "503" | "no-total">;
  /** Return a response for every request instead (e.g. 503). */
  override?: (url: string) => { status: number; json(): Promise<unknown> } | Error | undefined;
}) {
  const calls: string[] = [];
  const fn: FetchLike = async (url) => {
    calls.push(url);
    const o = opts.override?.(url);
    if (o instanceof Error) throw o;
    if (o) return o;
    let m = url.match(/\/rxcui\/([^/]+)\/(historystatus|properties)\.json$/);
    if (m && url.startsWith("https://rxnav.nlm.nih.gov/REST")) {
      const e = opts.rx?.[m[1]] ?? { status: "UNKNOWN" };
      const b = rxnavBody(m[1], e);
      return json(200, m[2] === "historystatus" ? b.hist : b.props);
    }
    if (url === "https://rxnav.nlm.nih.gov/REST/version.json")
      return json(200, { version: "02-Nov-2026", apiVersion: "3.1.358" });
    m = url.match(
      /^https:\/\/tx\.example\.org\/r4\/CodeSystem\/\$lookup\?system=http%3A%2F%2Fsnomed\.info%2Fsct&code=(\d+)&property=inactive$/,
    );
    if (m) {
      const code = m[1];
      if (code === "138875005") {
        const canary = opts.txCanary ?? "ok";
        if (canary === "404")
          return json(404, {
            resourceType: "OperationOutcome",
            issue: [{ severity: "error", code: "not-found" }],
          });
        if (canary === "503") return json(503, null);
        return json(
          200,
          lookup("138875005", "SNOMED CT Concept", canary === "no-flag" ? "omit" : false),
        );
      }
      const e = opts.tx?.[code];
      if (!e)
        return json(404, {
          resourceType: "OperationOutcome",
          issue: [
            { severity: "error", code: "not-found", diagnostics: `Unable to find code ${code}` },
          ],
        });
      return json(200, lookup(code, e.display, e.inactive ?? false));
    }
    if (url.startsWith("https://tx.example.org/r4/ValueSet/$expand?")) {
      const root = new URL(url).searchParams.get("url")?.match(/fhir_vs=isa\/(\d+)$/)?.[1] ?? "";
      const e = opts.expand?.[root];
      if (e === undefined) return json(404, { resourceType: "OperationOutcome", issue: [] });
      if (e === "503") return json(503, null);
      if (e === "no-total") return json(200, { resourceType: "ValueSet", expansion: {} });
      return json(200, { resourceType: "ValueSet", expansion: { total: e } });
    }
    if (url.startsWith("https://uts-ws.nlm.nih.gov/rest/search/current?")) {
      const u = new URL(url);
      const code = u.searchParams.get("string") ?? "";
      if (code === "138875005") {
        return opts.umlsCanary === false
          ? json(200, { result: { results: [{ ui: "NONE", name: "NO RESULTS" }] } })
          : json(200, {
              result: {
                results: [
                  {
                    ui: code,
                    name: "SNOMED CT Concept (SNOMED RT+CTV3)",
                    rootSource: "SNOMEDCT_US",
                  },
                ],
              },
            });
      }
      const name = opts.umls?.[code];
      return json(200, {
        result: {
          results: name
            ? [{ ui: code, name, rootSource: "SNOMEDCT_US" }]
            : [{ ui: "NONE", name: "NO RESULTS" }],
        },
      });
    }
    throw new Error(`unmocked url ${url}`);
  };
  return { fn, calls };
}

function lookup(code: string, display: string, inactive: boolean | "omit") {
  return {
    resourceType: "Parameters",
    parameter: [
      { name: "code", valueCode: code },
      { name: "system", valueUri: "http://snomed.info/sct" },
      {
        name: "version",
        valueString: "http://snomed.info/sct/900000000000207008/version/20260701",
      },
      { name: "display", valueString: display },
      ...(inactive === "omit"
        ? []
        : [
            {
              name: "property",
              part: [
                { name: "code", valueCode: "inactive" },
                { name: "value", valueBoolean: inactive },
              ],
            },
          ]),
    ],
  };
}

/* ---------------- packets and contexts ---------------- */

const DEP = "c7c385cd-420c-49b7-8b7e-db17c281f95c";
const PURPOSE = {
  clinical_focus: "focus",
  data_element_scope: "scope",
  inclusion_criteria: "inclusion",
  exclusion_criteria: "exclusion",
};
const RX_OK: Record<string, RxEntry> = {
  "1191": { status: "Active", tty: "IN", name: "aspirin" },
  "1364430": { status: "Active", tty: "IN", name: "apixaban" },
  "161": { status: "Active", tty: "IN", name: "acetaminophen" },
};

function rxPacket(over: Row = {}): PacketForVerification {
  return {
    title: "Anticoagulants",
    consumer_ref: { dependency_names: ["Anticoagulants"], dependency_ids: [DEP] },
    purpose: PURPOSE,
    code_system: "RxNorm",
    code_system_version: "RxNorm 2026-11-02",
    definition_type: "extensional",
    grouping_oids: [],
    codes: [
      { code: "1364430", display: "apixaban", tty: "IN", validated: true },
      { code: "1191", display: "aspirin", tty: "IN", validated: true },
    ],
    excluded_codes: [{ code: "161", display: "acetaminophen", reason: "analgesic" }],
    clinical_questions: [
      {
        id: "q1",
        question: "?",
        decision: "Keep",
        rationale: "r",
        decided_by: "c",
        decided_at: "t",
      },
    ],
    vsac_oid: null,
    ...over,
  };
}
function snomedPacket(over: Row = {}): PacketForVerification {
  return rxPacket({
    title: "Sepsis Indicators",
    code_system: "SNOMED CT",
    code_system_version: "SNOMED CT International 20260701",
    codes: [
      { code: "91302008", display: "Sepsis", validated: true },
      { code: "76571007", display: "Septic shock", validated: true },
    ],
    excluded_codes: [],
    ...over,
  });
}
const TX = { "91302008": { display: "Sepsis" }, "76571007": { display: "Septic shock" } };

function ctx(
  f: ReturnType<typeof mockFetch>,
  over: Partial<VerifyContext> & {
    maxRequests?: number | null;
    fhirBase?: string;
    umlsKey?: string;
  } = {},
): VerifyContext {
  return {
    env: makeHttpEnv({
      fetchImpl: f.fn,
      sleep: async () => {},
      rateGapMs: 0,
      maxRequests: over.maxRequests ?? null,
    }),
    snomed: createSnomedResolver({
      fhirBase: over.fhirBase ?? "https://tx.example.org/r4",
      umlsApiKey: over.umlsKey,
    }),
    lookupDependencies: async (ids) => ({ ok: true, found: ids.filter((i) => i === DEP) }),
    publishedValueSets: [],
    nowIso: () => "2026-12-04T00:00:00.000Z",
    ...over,
  };
}
const verdict = (o: VerifyOutcome) => o.kind;
const failuresOf = (o: VerifyOutcome) => (o.kind === "inconclusive" ? [] : o.verification.failures);
const checkOf = (o: VerifyOutcome, name: string) =>
  (o.kind === "inconclusive" ? o.checks : o.verification.checks).find((c) => c.name === name);

/* ================== verifyPacket ================== */

describe("verifyPacket: RxNorm (RxNav)", () => {
  it("all checks affirmative -> passed, with checks, source and version recorded", async () => {
    const f = mockFetch({ rx: RX_OK });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(out.verification.failures).toEqual([]);
    expect(out.verification.versions.rxnorm).toBe("2026-11-02");
    expect(out.verification.sources.rxnorm).toMatch(
      /RxNav REST https:\/\/rxnav\.nlm\.nih\.gov\/REST/,
    );
    expect(checkOf(out, "codes_active")).toMatchObject({ ok: true, severity: "error" });
    expect(checkOf(out, "code_tty")).toMatchObject({ ok: true });
    expect(out.verification.checks.every((c) => c.ok || c.severity === "warning")).toBe(true);
    // two lookups per code (status + properties) plus the release label
    expect(f.calls.filter((u) => u.includes("/rxcui/")).length).toBe(4);
  });

  it("an inactive code fails the packet and names the code (the packet's validated:true is not trusted)", async () => {
    const f = mockFetch({
      rx: { ...RX_OK, "1191": { status: "Obsolete", tty: "IN", name: "aspirin" } },
    });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(
      /1191 not active in RxNorm \(RxNav status Obsolete\)/,
    );
    expect(checkOf(out, "codes_active")).toMatchObject({ ok: false, severity: "error" });
  });

  it("an unknown code fails", async () => {
    const f = mockFetch({ rx: { "1364430": RX_OK["1364430"] } });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/1191 unknown to RxNorm/);
  });

  it("a wrong tty fails, naming both", async () => {
    const f = mockFetch({
      rx: { ...RX_OK, "1191": { status: "Active", tty: "PIN", name: "aspirin" } },
    });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/1191 is PIN in RxNorm, packet says IN/);
    expect(checkOf(out, "code_tty")).toMatchObject({ ok: false, severity: "error" });
  });

  it("a suppressed concept fails; a code with no claimed tty only warns", async () => {
    let f = mockFetch({
      rx: { ...RX_OK, "1191": { status: "Active", tty: "IN", name: "aspirin", suppress: "O" } },
    });
    expect(verdict(await verifyPacket(rxPacket(), ctx(f)))).toBe("failed");
    f = mockFetch({ rx: RX_OK });
    const out = await verifyPacket(
      rxPacket({ codes: [{ code: "1191", display: "aspirin", validated: true }] }),
      ctx(f),
    );
    expect(verdict(out)).toBe("passed");
    expect(out.kind === "passed" && out.verification.warnings.join(" ")).toMatch(/state no tty/);
  });

  it("a display-text difference is a WARNING and does not fail the packet; case, spacing and SNOMED tags are not differences", async () => {
    const f = mockFetch({
      rx: { ...RX_OK, "1191": { status: "Active", tty: "IN", name: "acetylsalicylic acid" } },
    });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(out.verification.warnings.join(" ")).toMatch(/1191 "aspirin" vs "acetylsalicylic acid"/);
    expect(checkOf(out, "display_text")).toMatchObject({ ok: false, severity: "warning" });
    expect(normalizeDisplay("  Sepsis   (DISORDER) ")).toBe(normalizeDisplay("sepsis"));
    expect(normalizeDisplay("Heparin, Porcine")).toBe("heparin, porcine");
  });

  it("a claimed version older than RxNav's current release is a warning only", async () => {
    const f = mockFetch({ rx: RX_OK });
    const out = await verifyPacket(rxPacket({ code_system_version: "RxNorm 2026-08-03" }), ctx(f));
    expect(verdict(out)).toBe("passed");
    expect(out.kind === "passed" && out.verification.warnings.join(" ")).toMatch(
      /Claimed version RxNorm 2026-08-03/,
    );
  });

  it("only digits ever reach a URL: a malformed code fails locally with no request for it", async () => {
    const f = mockFetch({ rx: RX_OK });
    const out = await verifyPacket(
      rxPacket({
        codes: [{ code: "1191/../../admin?x=1", display: "x", tty: "IN", validated: true }],
      }),
      ctx(f),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/not a valid RxCUI/);
    expect(f.calls.some((u) => u.includes("admin"))).toBe(false);
  });
});

describe("verifyPacket: local errors (fail without network)", () => {
  const cases: Array<[string, Row, RegExp, string]> = [
    [
      "a duplicate code",
      {
        codes: [
          { code: "1191", display: "a", tty: "IN" },
          { code: "1191", display: "a", tty: "IN" },
        ],
      },
      /Duplicate code\(s\) in codes: 1191/,
      "no_duplicate_codes",
    ],
    [
      "a code in both lists",
      { excluded_codes: [{ code: "1191", display: "a", reason: "r" }] },
      /both in codes and in excluded_codes: 1191/,
      "no_code_in_both_lists",
    ],
    [
      "an undecided clinical question",
      { clinical_questions: [{ id: "q1", decision: null }] },
      /1 clinical question\(s\) are still undecided/,
      "clinical_questions_decided",
    ],
    ["no codes in an extensional set", { codes: [] }, /needs at least one code/, "codes_present"],
    ["a blank title", { title: "  " }, /Missing required field\(s\): title/, "required_fields"],
    [
      "a missing code system version",
      { code_system_version: null },
      /code system version/,
      "required_fields",
    ],
    [
      "a missing purpose field",
      { purpose: { ...PURPOSE, exclusion_criteria: "  " } },
      /purpose\.exclusion_criteria/,
      "required_fields",
    ],
    ["a missing definition type", { definition_type: "" }, /definition type/, "required_fields"],
    [
      "no consumer dependency",
      { consumer_ref: { dependency_names: ["X"] } },
      /No consumer dependency is recorded/,
      "consumer_dependencies",
    ],
    [
      "a consumer dependency that does not exist",
      { consumer_ref: { dependency_ids: [DEP, "11111111-1111-4111-8111-111111111111"] } },
      /not found in value_set_dependencies: 11111111/,
      "consumer_dependencies",
    ],
    [
      "a malformed dependency id",
      { consumer_ref: { dependency_ids: ["x'; drop table y;--"] } },
      /not a valid id/,
      "consumer_dependencies",
    ],
    [
      "an intensional definition",
      { definition_type: "intensional" },
      /Only extensional value sets can be verified/,
      "definition_type_verifiable",
    ],
    [
      "a code system with no verifier",
      { code_system: "LOINC" },
      /no automatic verifier/,
      "code_system_verifiable",
    ],
    [
      "too many codes",
      {
        codes: Array.from({ length: 401 }, (_, i) => ({
          code: String(100000 + i),
          display: "x",
          tty: "IN",
        })),
      },
      /Too many codes/,
      "codes_bounded",
    ],
  ];
  for (const [label, over, re, check] of cases) {
    it(`${label} -> failed, no terminology request made`, async () => {
      const f = mockFetch({ rx: RX_OK });
      const out = await verifyPacket(rxPacket(over), ctx(f));
      expect(verdict(out)).toBe("failed");
      expect(failuresOf(out).join(" ")).toMatch(re);
      expect(checkOf(out, check)).toMatchObject({ ok: false, severity: "error" });
      expect(checkOf(out, "codes_active")?.detail).toMatch(/Not checked/);
      expect(f.calls).toEqual([]);
    });
  }

  it("name collision: a published value set with the same name and a different OID is an error unless the packet already has a vsac_oid", async () => {
    const f = mockFetch({ rx: RX_OK });
    const published = [{ name: " anticoagulants ", oid: "2.16.840.1.113762.1.4.1021.9" }];
    const out = await verifyPacket(rxPacket(), ctx(f, { publishedValueSets: published }));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(
      /published value set named "Anticoagulants" already exists \(OID 2\.16\.840\.1\.113762\.1\.4\.1021\.9\)/,
    );
    const withOid = await verifyPacket(
      rxPacket({ vsac_oid: "2.16.840.1.113762.1.4.1021.9" }),
      ctx(mockFetch({ rx: RX_OK }), { publishedValueSets: published }),
    );
    expect(verdict(withOid)).toBe("passed");
    const other = await verifyPacket(
      rxPacket(),
      ctx(mockFetch({ rx: RX_OK }), { publishedValueSets: [{ name: "NSAIDs", oid: "1.2.3" }] }),
    );
    expect(verdict(other)).toBe("passed");
  });
});

describe("verifyPacket: transient trouble is inconclusive, never passed, never failed", () => {
  it("HTTP 503 on every request -> inconclusive (after one retry per lookup)", async () => {
    const f = mockFetch({
      rx: RX_OK,
      override: (u) => (u.includes("/rxcui/") ? json(503, null) : undefined),
    });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("inconclusive");
    if (out.kind !== "inconclusive") return;
    expect(out.error).toMatch(/inconclusive; first: RxNav status lookup: HTTP 503/);
    expect(f.calls.filter((u) => u.includes("historystatus")).length).toBe(4); // 2 codes x (try + retry)
  });

  it.each([
    ["HTTP 429", () => json(429, null)],
    ["HTTP 500", () => json(500, null)],
    ["a network error", () => new Error("fetch failed")],
    [
      "a 200 with an unreadable body",
      () => ({
        status: 200,
        json: async () => {
          throw new Error("bad json");
        },
      }),
    ],
    ["a 200 with an unexpected shape", () => json(200, { hello: "world" })],
    ["a 404 from RxNav", () => json(404, null)],
  ])("%s -> inconclusive", async (_label, make) => {
    const f = mockFetch({
      rx: RX_OK,
      override: (u) => (u.includes("/rxcui/") ? (make() as never) : undefined),
    });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("inconclusive");
  });

  it("a request that never answers times out (AbortError) -> inconclusive", async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    const c = ctx(mockFetch({}));
    c.env = makeHttpEnv({ fetchImpl, sleep: async () => {}, rateGapMs: 0, timeoutMs: 5 });
    const out = await verifyPacket(rxPacket(), c);
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/timed out after 5 ms/);
  });

  it("one transient answer that recovers on the retry still passes", async () => {
    let n = 0;
    const f = mockFetch({
      rx: RX_OK,
      override: (u) =>
        u.includes("1191/historystatus") && n++ === 0 ? json(503, null) : undefined,
    });
    expect(verdict(await verifyPacket(rxPacket(), ctx(f)))).toBe("passed");
  });

  it("an exhausted request budget is inconclusive", async () => {
    const f = mockFetch({ rx: RX_OK });
    const out = await verifyPacket(rxPacket(), ctx(f, { maxRequests: 2 }));
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/budget exhausted/);
  });

  it("a definitive failure wins over an inconclusive lookup elsewhere (the packet cannot pass anyway)", async () => {
    const f = mockFetch({
      rx: { "1364430": RX_OK["1364430"] }, // 1191 unknown -> definitive
      override: (u) => (u.includes("1364430/properties") ? json(503, null) : undefined),
    });
    const out = await verifyPacket(rxPacket(), ctx(f));
    expect(verdict(out)).toBe("failed");
  });

  it("a failing consumer-dependency query is inconclusive", async () => {
    const f = mockFetch({ rx: RX_OK });
    const out = await verifyPacket(
      rxPacket(),
      ctx(f, { lookupDependencies: async () => ({ ok: false, error: "connection reset" }) }),
    );
    expect(verdict(out)).toBe("inconclusive");
  });
});

describe("verifyPacket: SNOMED CT", () => {
  it("FHIR terminology server: calibrated, every code active -> passed; records source and release", async () => {
    const f = mockFetch({ tx: TX });
    const out = await verifyPacket(snomedPacket(), ctx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(out.verification.sources.snomed).toMatch(
      /FHIR terminology server https:\/\/tx\.example\.org\/r4/,
    );
    expect(out.verification.versions.snomed).toBe(
      "http://snomed.info/sct/900000000000207008/version/20260701",
    );
    expect(out.verification.warnings).toEqual([]);
    // 1 calibration + 2 codes
    expect(f.calls.length).toBe(3);
  });

  it("inactive=true -> failed; unknown code (404 not-found) -> failed; tag/case differences in display do not warn", async () => {
    const f = mockFetch({ tx: { "91302008": { display: "Sepsis (disorder)", inactive: true } } });
    const out = await verifyPacket(snomedPacket(), ctx(f));
    expect(verdict(out)).toBe("failed");
    const text = failuresOf(out).join(" ");
    expect(text).toMatch(/91302008 inactive in SNOMED CT/);
    expect(text).toMatch(/76571007 not found in SNOMED CT/);

    const ok = await verifyPacket(
      snomedPacket(),
      ctx(
        mockFetch({
          tx: {
            "91302008": { display: "SEPSIS (disorder)" },
            "76571007": { display: "Septic  shock" },
          },
        }),
      ),
    );
    expect(verdict(ok)).toBe("passed");
    expect(ok.kind === "passed" && ok.verification.warnings).toEqual([]);
  });

  it("a SNOMED display mismatch is a warning", async () => {
    const out = await verifyPacket(
      snomedPacket(),
      ctx(mockFetch({ tx: { ...TX, "91302008": { display: "Systemic infection" } } })),
    );
    expect(verdict(out)).toBe("passed");
    expect(out.kind === "passed" && out.verification.warnings.join(" ")).toMatch(
      /91302008 "Sepsis" vs "Systemic infection"/,
    );
  });

  it("claimed SNOMED version date different from the server's -> warning only", async () => {
    const out = await verifyPacket(
      snomedPacket({ code_system_version: "SNOMED CT International 20250101" }),
      ctx(mockFetch({ tx: TX })),
    );
    expect(verdict(out)).toBe("passed");
    expect(out.kind === "passed" && out.verification.warnings.join(" ")).toMatch(/Claimed version/);
  });

  it("a server that fails calibration is INCONCLUSIVE, not 'every code unknown': 404, 503, or no explicit inactive flag", async () => {
    for (const txCanary of ["404", "503", "no-flag"] as const) {
      const f = mockFetch({ tx: TX, txCanary });
      const out = await verifyPacket(snomedPacket(), ctx(f));
      expect(verdict(out), txCanary).toBe("inconclusive");
      expect(out.kind === "inconclusive" && out.error).toMatch(/no usable SNOMED CT source/);
      expect(f.calls.length).toBeLessThanOrEqual(2); // calibration (+retry), no per-code requests
    }
  });

  it("a code whose server answer omits the inactive flag is inconclusive, never passed", async () => {
    const f = mockFetch({ tx: { ...TX, "91302008": { display: "Sepsis", inactive: "omit" } } });
    const out = await verifyPacket(snomedPacket(), ctx(f));
    expect(verdict(out)).toBe("inconclusive");
  });

  it("falls back to UMLS when the FHIR server cannot be calibrated and a key is configured", async () => {
    const f = mockFetch({
      tx: TX,
      txCanary: "503",
      umls: { "91302008": "Sepsis (disorder)", "76571007": "Septic shock (disorder)" },
    });
    const out = await verifyPacket(snomedPacket(), ctx(f, { umlsKey: "SECRET-KEY" }));
    expect(verdict(out)).toBe("passed");
    expect(out.kind === "passed" && out.verification.sources.snomed).toMatch(/UMLS UTS search/);
    // the key is used on the wire but is never written into the recorded verification
    expect(JSON.stringify(out)).not.toContain("SECRET-KEY");
    const umlsUrl = f.calls.find((u) => u.startsWith("https://uts-ws"))!;
    expect(umlsUrl).toContain("includeObsolete=false");
    expect(umlsUrl).toContain("includeSuppressible=false");
  });

  it("UMLS: a code with no current match fails; a transport error mentioning the key is redacted", async () => {
    const f = mockFetch({ txCanary: "503", umls: { "91302008": "Sepsis (disorder)" } });
    const out = await verifyPacket(snomedPacket(), ctx(f, { umlsKey: "SECRET-KEY" }));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/76571007 not an active SNOMED CT concept/);

    const leaky = mockFetch({
      txCanary: "503",
      override: (u) =>
        u.startsWith("https://uts-ws")
          ? new Error(`error sending request for url (${u})`)
          : undefined,
    });
    const out2 = await verifyPacket(snomedPacket(), ctx(leaky, { umlsKey: "SECRET-KEY" }));
    expect(verdict(out2)).toBe("inconclusive");
    expect(JSON.stringify(out2)).not.toContain("SECRET-KEY");
  });

  it("only digits reach the URL for SNOMED too", async () => {
    const f = mockFetch({ tx: TX });
    const out = await verifyPacket(
      snomedPacket({ codes: [{ code: "91302008&x=../", display: "x", validated: true }] }),
      ctx(f),
    );
    expect(verdict(out)).toBe("failed");
    expect(f.calls.every((u) => !u.includes("&x="))).toBe(true);
  });

  it("classifies code system labels; parses a $lookup Parameters body", () => {
    expect(classifyCodeSystem("RxNorm")).toBe("rxnorm");
    expect(classifyCodeSystem(" SNOMED CT ")).toBe("snomed");
    expect(classifyCodeSystem("SNOMED CT International")).toBe("snomed");
    expect(classifyCodeSystem("LOINC")).toBe("other");
    expect(parseFhirLookup(lookup("1", "x", true))).toMatchObject({ display: "x", inactive: true });
    expect(parseFhirLookup({ resourceType: "OperationOutcome" })).toBeNull();
  });
});

/* ================== the engine pass ================== */

const T0 = Date.parse("2026-12-04T00:00:00.000Z");
const H = 60 * 60_000;

function packetRow(over: Row = {}): Row {
  return {
    id: "p1",
    slug: "anticoagulants",
    status: "ready_to_author",
    ...(rxPacket() as Row),
    verification_status: "pending",
    verification: {},
    verified_at: null,
    updated_at: "2026-12-03T10:00:00.000000+00:00",
    ...over,
  };
}
function passDb(packets: Row[], extra: Record<string, Row[]> = {}): FakeDb {
  return makeFakeDb({
    vsac_authoring_packets: packets,
    value_set_dependencies: [{ id: DEP }],
    custom_value_sets: [{ name: "Sepsis", status: "published", oid: "1.2.3" }],
    ...extra,
  });
}
const run = (db: FakeDb, f: ReturnType<typeof mockFetch>, clock: { t: number }, over: Row = {}) =>
  runPacketVerificationPass(db as never, {
    fetchImpl: f.fn,
    sleep: async () => {},
    rateGapMs: 0,
    now: () => clock.t,
    snomedFhirBase: "https://tx.example.org/r4",
    ...over,
  });
const packetsOf = (db: FakeDb) => db.tables.vsac_authoring_packets;
const logs = (db: FakeDb) => db.tables.auto_terminologist_log ?? [];

describe("runPacketVerificationPass", () => {
  it("passes a pending packet: status, verified_at and verification written; ONE log row; no audit_events; no status writes", async () => {
    const db = passDb([packetRow()]);
    const clock = { t: T0 };
    const out = await run(db, mockFetch({ rx: RX_OK }), clock);
    expect(out).toMatchObject({
      candidates: 1,
      due: 1,
      attempted: 1,
      passed: 1,
      failed: 0,
      inconclusive: 0,
    });
    const p = packetsOf(db)[0];
    expect(p.verification_status).toBe("passed");
    expect(p.verified_at).toBe("2026-12-04T00:00:00.000Z");
    expect(p.verification.checks.length).toBeGreaterThan(5);
    expect(logs(db)).toHaveLength(1);
    expect(logs(db)[0].message).toMatch(/verification pending -> passed/);
    expect(db.tables.audit_events ?? []).toHaveLength(0);
    const updates = db.writes.filter((w) => w.table === "vsac_authoring_packets");
    for (const w of updates) {
      expect(w.op).toBe("update");
      expect(
        Object.keys(w.payload as object)
          .filter((k) => k !== "__where")
          .sort(),
      ).toEqual(["verification", "verification_status", "verified_at"]);
    }
    expect(p.status).toBe("ready_to_author");
    expect(p.codes).toEqual(packetRow().codes); // content untouched
  });

  it("is idempotent: a fresh pass is not re-verified (no requests), and after 24h it is, without a new log row if nothing changed", async () => {
    const db = passDb([packetRow()]);
    const clock = { t: T0 };
    await run(db, mockFetch({ rx: RX_OK }), clock);
    const f2 = mockFetch({ rx: RX_OK });
    clock.t = T0 + 23 * H;
    expect((await run(db, f2, clock)).due).toBe(0);
    expect(f2.calls).toEqual([]);
    clock.t = T0 + 25 * H;
    const out = await run(db, f2, clock);
    expect(out).toMatchObject({ due: 1, attempted: 1, passed: 1 });
    expect(f2.calls.length).toBeGreaterThan(0);
    expect(logs(db)).toHaveLength(1); // only the original pending -> passed
    expect(packetsOf(db)[0].verified_at).toBe(new Date(T0 + 25 * H).toISOString());
  });

  it("a re-verification that now fails flips passed -> failed and logs it once", async () => {
    const db = passDb([packetRow()]);
    const clock = { t: T0 };
    await run(db, mockFetch({ rx: RX_OK }), clock);
    clock.t = T0 + 25 * H;
    await run(
      db,
      mockFetch({ rx: { ...RX_OK, "1191": { status: "Remapped", tty: "IN" } } }),
      clock,
    );
    const p = packetsOf(db)[0];
    expect(p.verification_status).toBe("failed");
    expect(p.verified_at).toBeNull();
    expect(p.verification.failures[0]).toMatch(/1191 not active in RxNorm/);
    expect(logs(db).map((l) => l.action)).toEqual([
      "packet_verified",
      "packet_verification_changed",
    ]);
  });

  it("a transient error leaves the packet pending with last_error, writes no log, and the next cycle retries and passes", async () => {
    const db = passDb([packetRow()]);
    const clock = { t: T0 };
    const down = mockFetch({
      rx: RX_OK,
      override: (u) => (u.includes("/rxcui/") ? json(503, null) : undefined),
    });
    const out = await run(db, down, clock);
    expect(out).toMatchObject({ attempted: 1, inconclusive: 1, passed: 0, failed: 0 });
    let p = packetsOf(db)[0];
    expect(p.verification_status).toBe("pending");
    expect(p.verified_at).toBeNull();
    expect(p.verification.last_error).toMatch(/HTTP 503/);
    expect(p.verification.last_attempt_at).toBe("2026-12-04T00:00:00.000Z");
    expect(logs(db)).toHaveLength(0);
    clock.t = T0 + 10 * 60_000;
    const out2 = await run(db, mockFetch({ rx: RX_OK }), clock);
    expect(out2.passed).toBe(1);
    p = packetsOf(db)[0];
    expect(p.verification_status).toBe("passed");
    expect(p.verification.last_error).toBeUndefined();
  });

  it("a transient error on a previously PASSED, unchanged packet keeps the pass for 72h, then drops it to pending", async () => {
    const db = passDb([packetRow()]);
    const clock = { t: T0 };
    await run(db, mockFetch({ rx: RX_OK }), clock);
    const down = mockFetch({
      rx: RX_OK,
      override: (u) => (u.includes("/rxcui/") ? json(503, null) : undefined),
    });
    clock.t = T0 + 25 * H;
    await run(db, down, clock);
    expect(packetsOf(db)[0]).toMatchObject({ verification_status: "passed" });
    expect(packetsOf(db)[0].verification.last_error).toMatch(/503/);
    expect(packetsOf(db)[0].verification.checks.length).toBeGreaterThan(5); // prior evidence kept
    clock.t = T0 + 73 * H;
    await run(db, down, clock);
    expect(packetsOf(db)[0]).toMatchObject({ verification_status: "pending", verified_at: null });
    expect(logs(db).at(-1)!.message).toMatch(/passed -> pending/);
  });

  it("a FAILED packet stays failed through a transient error (evidence unchanged) and is re-checked after 6h", async () => {
    const db = passDb([
      packetRow({ codes: [{ code: "999999", display: "x", tty: "IN", validated: true }] }),
    ]);
    const clock = { t: T0 };
    await run(db, mockFetch({ rx: RX_OK }), clock);
    expect(packetsOf(db)[0].verification_status).toBe("failed");
    const f = mockFetch({ rx: RX_OK });
    clock.t = T0 + 5 * H;
    expect((await run(db, f, clock)).due).toBe(0);
    clock.t = T0 + 7 * H;
    await run(db, mockFetch({ rx: RX_OK, override: () => json(503, null) }), clock);
    expect(packetsOf(db)[0].verification_status).toBe("failed");
    expect(packetsOf(db)[0].verification.last_error).toMatch(/503/);
  });

  it("fails a packet with an undecided question without any terminology request, and logs the failure once", async () => {
    const db = passDb([
      packetRow({
        status: "needs_clinical_decision",
        clinical_questions: [{ id: "q1", decision: null }],
      }),
    ]);
    const f = mockFetch({ rx: RX_OK });
    await run(db, f, { t: T0 });
    expect(f.calls).toEqual([]);
    expect(packetsOf(db)[0]).toMatchObject({ verification_status: "failed" });
    expect(logs(db)).toHaveLength(1);
    expect(logs(db)[0].message).toMatch(/pending -> failed\. 1 problem\(s\): 1 clinical question/);
  });

  it("is bounded: at most 15 packets per cycle (configurable), pending first, then the oldest check", async () => {
    const rows = Array.from({ length: 17 }, (_, i) =>
      packetRow({
        id: `p${i}`,
        slug: `s${i}`,
        title: `Set ${i}`,
        updated_at: `2026-12-03T10:00:${String(i).padStart(2, "0")}.000000+00:00`,
      }),
    );
    const db = passDb([
      ...rows,
      packetRow({
        id: "old",
        slug: "old",
        title: "Old pass",
        verification_status: "passed",
        verified_at: new Date(T0 - 30 * H).toISOString(),
      }),
    ]);
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 });
    expect(out).toMatchObject({ candidates: 18, due: 18, attempted: 15 });
    const done = packetsOf(db).filter(
      (p) => p.verification_status === "passed" && p.verified_at === new Date(T0).toISOString(),
    );
    expect(done.map((p) => p.id).sort()).toEqual(
      Array.from({ length: 15 }, (_, i) => `p${i}`).sort(),
    ); // pending first (oldest first); the stale pass waits
    expect(packetsOf(db).find((p) => p.id === "old")!.verified_at).toBe(
      new Date(T0 - 30 * H).toISOString(),
    );
    const next = await run(db, mockFetch({ rx: RX_OK }), { t: T0 + 1 }, { limit: 2 });
    expect(next.attempted).toBe(2);
  });

  it("only draft / needs_clinical_decision / ready_to_author packets are verified", async () => {
    const db = passDb([
      packetRow({ id: "a", slug: "a", status: "authoring_in_vsac" }),
      packetRow({ id: "b", slug: "b", status: "published" }),
      packetRow({ id: "c", slug: "c", status: "withdrawn" }),
    ]);
    const f = mockFetch({ rx: RX_OK });
    const out = await run(db, f, { t: T0 });
    expect(out).toMatchObject({ candidates: 0, due: 0, attempted: 0 });
    expect(f.calls).toEqual([]);
    expect(db.writes).toEqual([]);
  });

  it("respects the kill switch: nothing verified, nothing written", async () => {
    const db = passDb([packetRow()], { system_settings: [{ id: 1, automation_enabled: false }] });
    const f = mockFetch({ rx: RX_OK });
    const out = await run(db, f, { t: T0 });
    expect(out.skipped).toBe("automation-off");
    expect(f.calls).toEqual([]);
    expect(packetsOf(db)[0].verification_status).toBe("pending");
    expect(db.writes).toEqual([]);
  });

  it("does not stamp a stale pass when the packet was edited while its codes were being looked up", async () => {
    const db = passDb([packetRow()]);
    const f = mockFetch({
      rx: RX_OK,
      override: () => {
        // a concurrent edit (the DB trigger would also reset it to pending)
        // (replace the row object: the fake hands out live references, a real client hands out copies)
        packetsOf(db)[0] = {
          ...packetsOf(db)[0],
          updated_at: "2026-12-04T00:00:01.000000+00:00",
          title: "Edited during verification",
        };
        return undefined;
      },
    });
    const out = await run(db, f, { t: T0 });
    expect(out.passed).toBe(1); // verified, but the conditional write matched no row
    expect(packetsOf(db)[0].verification_status).toBe("pending");
    expect(packetsOf(db)[0].verified_at).toBeNull();
    expect(logs(db)).toHaveLength(0);
  });

  it("does nothing, quietly, until the 1b migration is applied", async () => {
    const db = passDb([packetRow()]);
    const orig = db.from.bind(db);
    db.from = ((t: string) => {
      const q = orig(t) as unknown as { then: (a: (v: unknown) => unknown) => unknown };
      if (t === "vsac_authoring_packets")
        q.then = (res) =>
          Promise.resolve({
            data: null,
            error: { code: "42703", message: 'column "verification_status" does not exist' },
          }).then(res);
      return q;
    }) as never;
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 });
    expect(out.skipped).toBe("migration-not-applied");
  });

  it("skips (writes nothing) when the published value-set lookup fails", async () => {
    const db = passDb([packetRow()]);
    const orig = db.from.bind(db);
    db.from = ((t: string) => {
      const q = orig(t) as unknown as { then: (a: (v: unknown) => unknown) => unknown };
      if (t === "custom_value_sets")
        q.then = (res) => Promise.resolve({ data: null, error: { message: "boom" } }).then(res);
      return q;
    }) as never;
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 });
    expect(out.skipped).toBe("value-set-lookup-failed");
    expect(db.writes).toEqual([]);
  });

  it("verifies SNOMED packets with the shared, once-per-pass calibration", async () => {
    const db = passDb([
      packetRow({ id: "s1", slug: "s1", ...(snomedPacket() as Row) }),
      packetRow({
        id: "s2",
        slug: "s2",
        ...(snomedPacket({ title: "Other sepsis set" }) as Row),
        updated_at: "2026-12-03T10:00:01.000000+00:00",
      }),
    ]);
    const f = mockFetch({ tx: TX });
    const out = await run(db, f, { t: T0 });
    expect(out.passed).toBe(2);
    expect(f.calls.filter((u) => u.includes("code=138875005")).length).toBe(1);
  });

  it("ordering helper: pending first, then the oldest check", () => {
    const now = T0;
    expect(packetVerificationDue(packetRow(), now)).toMatchObject({ due: true, rank: 0 });
    expect(
      packetVerificationDue(
        packetRow({ verification_status: "passed", verified_at: new Date(T0 - H).toISOString() }),
        now,
      ),
    ).toMatchObject({ due: false, rank: 1 });
    expect(
      packetVerificationDue(
        packetRow({
          verification_status: "failed",
          verification: { checked_at: new Date(T0 - 7 * H).toISOString() },
        }),
        now,
      ).due,
    ).toBe(true);
  });
});

describe("cycle wiring", () => {
  it("the browser copy (no verifyPackets) never verifies or touches packets", async () => {
    const db = passDb([packetRow()]);
    const out = await runAutoTerminologistCycle(db as never, "holder");
    expect(out.packetVerification?.skipped).toBe("not-enabled");
    expect(db.writes.some((w) => w.table === "vsac_authoring_packets")).toBe(false);
  });

  it("the edge function opt-in verifies packets in the cycle; the kill switch stops the whole cycle first", async () => {
    const db = passDb([packetRow()]);
    const f = mockFetch({ rx: RX_OK });
    const out = await runAutoTerminologistCycle(db as never, "holder", {
      verifyPackets: { fetchImpl: f.fn, sleep: async () => {}, rateGapMs: 0 },
    });
    expect(out.packetVerification).toMatchObject({ attempted: 1, passed: 1 });
    expect(packetsOf(db)[0].verification_status).toBe("passed");

    const off = passDb([packetRow()], { system_settings: [{ id: 1, automation_enabled: false }] });
    const f2 = mockFetch({ rx: RX_OK });
    const out2 = await runAutoTerminologistCycle(off as never, "holder", {
      verifyPackets: { fetchImpl: f2.fn },
    });
    expect(out2.ran).toBe(false);
    expect(f2.calls).toEqual([]);
  });
});

/* ================== revisions (consumer_ref.revises) ================== */

describe("verifyPacket: a packet that is a NEW VERSION of an existing value set", () => {
  const TARGET = "2.16.840.1.113762.1.4.1021.9";
  const revising = (revises: unknown, over: Row = {}) => {
    const base = rxPacket();
    return rxPacket({
      consumer_ref: { ...(base.consumer_ref as Row), revises },
      ...over,
    });
  };
  const rev = { oid: TARGET, name: "Anticoagulants", source: "library", add_codes: [] };
  const published = [{ name: "Anticoagulants", oid: TARGET }];

  it("the name collision is not raised for the set it revises, and revision_target passes", async () => {
    const out = await verifyPacket(
      revising(rev),
      ctx(mockFetch({ rx: RX_OK }), { publishedValueSets: published }),
    );
    expect(verdict(out)).toBe("passed");
    expect(checkOf(out, "name_collision")).toMatchObject({ ok: true });
    expect(checkOf(out, "revision_target")).toMatchObject({ ok: true, severity: "error" });
    expect(checkOf(out, "revision_target")?.detail).toContain(TARGET);
  });

  it("a different published set with the same name is still a collision", async () => {
    const out = await verifyPacket(
      revising(rev),
      ctx(mockFetch({ rx: RX_OK }), {
        publishedValueSets: [
          { name: "Anticoagulants", oid: TARGET },
          { name: "Anticoagulants", oid: "9.9.9" },
        ],
      }),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/already exists \(OID 9\.9\.9\)/);
    expect(failuresOf(out).join(" ")).not.toContain(TARGET);
  });

  it("without revises the same published set is still a collision and there is no revision_target check", async () => {
    const out = await verifyPacket(
      rxPacket(),
      ctx(mockFetch({ rx: RX_OK }), { publishedValueSets: published }),
    );
    expect(verdict(out)).toBe("failed");
    expect(checkOf(out, "revision_target")).toBeUndefined();
  });

  it("revision_target fails with a readable reason when the OID is nowhere", async () => {
    const out = await verifyPacket(
      revising(rev),
      ctx(mockFetch({ rx: RX_OK }), { publishedValueSets: [{ name: "NSAIDs", oid: "1.2.3" }] }),
    );
    expect(verdict(out)).toBe("failed");
    expect(checkOf(out, "revision_target")).toMatchObject({ ok: false, severity: "error" });
    expect(failuresOf(out).join(" ")).toBe(
      `This packet is a new version of the value set with OID ${TARGET}, but no published value set or authoring packet has that OID.`,
    );
  });

  it("revision_target passes when the OID belongs to an authoring packet", async () => {
    const out = await verifyPacket(
      revising(rev),
      ctx(mockFetch({ rx: RX_OK }), { publishedValueSets: [], packetOids: [TARGET] }),
    );
    expect(verdict(out)).toBe("passed");
    expect(checkOf(out, "revision_target")).toMatchObject({ ok: true });
  });

  it("revision_target fails when revises has no OID", async () => {
    const out = await verifyPacket(
      revising({ name: "Anticoagulants" }),
      ctx(mockFetch({ rx: RX_OK })),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/consumer_ref\.revises has no OID/);
  });

  it("everything else still applies to codes: an inactive code fails a revision", async () => {
    const out = await verifyPacket(
      revising(rev),
      ctx(
        mockFetch({ rx: { ...RX_OK, "1191": { status: "Obsolete", tty: "IN", name: "aspirin" } } }),
        { publishedValueSets: published },
      ),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/1191 not active/);
    expect(checkOf(out, "revision_target")).toMatchObject({ ok: true });
  });
});

describe("runPacketVerificationPass: revisions", () => {
  const TARGET = "2.16.840.1.113762.1.4.1021.9";
  const revRow = (over: Row = {}) => {
    const base = packetRow();
    return packetRow({
      consumer_ref: {
        ...(base.consumer_ref as Row),
        revises: { oid: TARGET, name: "Anticoagulants", source: "library", add_codes: [] },
      },
      ...over,
    });
  };

  it("passes a revision whose target is a published library set with the same name", async () => {
    const db = passDb([revRow()], {
      custom_value_sets: [{ name: "Anticoagulants", status: "published", oid: TARGET }],
    });
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 });
    expect(out).toMatchObject({ attempted: 1, passed: 1, failed: 0 });
  });

  it("fails a revision whose target does not exist", async () => {
    const db = passDb([revRow()]);
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 });
    expect(out).toMatchObject({ attempted: 1, passed: 0, failed: 1 });
    expect(packetsOf(db)[0].verification.failures.join(" ")).toMatch(
      /no published value set or authoring packet has that OID/,
    );
  });

  it("finds a target that exists only as an authoring packet", async () => {
    const db = passDb([
      revRow(),
      packetRow({
        id: "p2",
        slug: "other",
        status: "published",
        vsac_oid: TARGET,
        verification_status: "passed",
        title: "Other",
      }),
    ]);
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 });
    expect(out).toMatchObject({ passed: 1, failed: 0 });
  });
});

/* ================== intensional rule: descendants and self of ONE SNOMED concept ================== */

describe("verifyPacket: an intensional packet with consumer_ref.rule", () => {
  const RULE = {
    type: "descendant-or-self",
    code: "38341003",
    display: "Hypertension",
    expansion_total: 2105,
  };
  const ruleRef = (rule: unknown = RULE) => ({
    dependency_names: [],
    dependency_ids: [DEP],
    ...(rule === null ? {} : { rule }),
  });
  const rulePacket = (over: Row = {}) =>
    snomedPacket({
      title: "Hypertension",
      definition_type: "intensional",
      codes: [],
      excluded_codes: [],
      consumer_ref: ruleRef(),
      ...over,
    });
  const TXH = { ...TX, "38341003": { display: "Hypertension" } };

  it("passes deterministically: root active + expansion total within 1..5000; records both checks", async () => {
    const f = mockFetch({ tx: TXH, expand: { "38341003": 2105 } });
    const out = await verifyPacket(rulePacket(), ctx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(checkOf(out, "intensional_root_active")).toMatchObject({ ok: true, severity: "error" });
    expect(checkOf(out, "intensional_expansion")).toMatchObject({ ok: true, severity: "error" });
    expect(checkOf(out, "intensional_expansion")?.detail).toMatch(/expands to 2105 concept/);
    expect(checkOf(out, "definition_type_verifiable")).toBeUndefined();
    expect(out.verification.versions.snomed).toBe(
      "http://snomed.info/sct/900000000000207008/version/20260701",
    );
    expect(out.verification.warnings).toEqual([]);
    // calibration + root lookup + one total-only expansion
    expect(f.calls).toHaveLength(3);
  });

  it.each([
    [0, /expands to 0 concept\(s\); only 1 to 5000/],
    [5001, /expands to 5001 concept\(s\); only 1 to 5000/],
  ])("an expansion of %i is outside the bounds -> failed", async (total, re) => {
    const out = await verifyPacket(
      rulePacket(),
      ctx(mockFetch({ tx: TXH, expand: { "38341003": total } })),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(re);
    expect(checkOf(out, "intensional_expansion")).toMatchObject({ ok: false, severity: "error" });
    expect(checkOf(out, "intensional_root_active")).toMatchObject({ ok: true });
  });

  it("the bounds are inclusive: 1 and 5000 pass", async () => {
    for (const total of [1, 5000]) {
      const out = await verifyPacket(
        rulePacket(),
        ctx(mockFetch({ tx: TXH, expand: { "38341003": total } })),
      );
      expect(verdict(out)).toBe("passed");
    }
  });

  it("an inactive or unknown root -> failed, and the expansion is not even requested", async () => {
    const f = mockFetch({
      tx: { "38341003": { display: "Hypertension", inactive: true } },
      expand: { "38341003": 10 },
    });
    const out = await verifyPacket(rulePacket(), ctx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/root concept 38341003 is not active in SNOMED CT/);
    expect(checkOf(out, "intensional_root_active")).toMatchObject({ ok: false });
    expect(checkOf(out, "intensional_expansion")).toMatchObject({ ok: false });
    expect(f.calls.some((u) => u.includes("$expand"))).toBe(false);

    const unknown = await verifyPacket(
      rulePacket({ consumer_ref: ruleRef({ ...RULE, code: "999999999" }) }),
      ctx(mockFetch({ tx: TXH })),
    );
    expect(verdict(unknown)).toBe("failed");
    expect(failuresOf(unknown).join(" ")).toMatch(/not found in SNOMED CT/);
  });

  it.each([
    ["a 503 on the expansion", { "38341003": "503" as const }],
    ["an expansion with no total", { "38341003": "no-total" as const }],
  ])("%s is INCONCLUSIVE, never passed or failed", async (_l, expand) => {
    const out = await verifyPacket(rulePacket(), ctx(mockFetch({ tx: TXH, expand })));
    expect(verdict(out)).toBe("inconclusive");
  });

  it("a SNOMED source that cannot expand a hierarchy (UMLS fallback) is inconclusive", async () => {
    const f = mockFetch({
      txCanary: "503",
      umlsCanary: true,
      umls: { "38341003": "Hypertension (disorder)" },
    });
    const out = await verifyPacket(rulePacket(), ctx(f, { umlsKey: "k" }));
    expect(verdict(out)).toBe("inconclusive");
  });

  it("records a warning (not a failure) when the expansion total drifted from the recorded one", async () => {
    const out = await verifyPacket(
      rulePacket(),
      ctx(mockFetch({ tx: TXH, expand: { "38341003": 2200 } })),
    );
    expect(verdict(out)).toBe("passed");
    if (out.kind === "passed")
      expect(out.verification.warnings.join(" ")).toMatch(/recorded expansion total was 2105/);
  });

  it("an intensional packet WITHOUT a recognised rule still fails as before, with no terminology request", async () => {
    const bad: Array<[string, unknown]> = [
      ["no rule", null],
      ["an unknown rule type", { ...RULE, type: "child-of" }],
      ["a rule with no code", { ...RULE, code: "" }],
      ["a rule with a malformed code", { ...RULE, code: "abc" }],
    ];
    for (const [, rule] of bad) {
      const f = mockFetch({ tx: TXH, expand: { "38341003": 10 } });
      const out = await verifyPacket(rulePacket({ consumer_ref: ruleRef(rule) }), ctx(f));
      expect(verdict(out)).toBe("failed");
      expect(failuresOf(out).join(" ")).toMatch(/Only extensional value sets can be verified/);
      expect(checkOf(out, "definition_type_verifiable")).toMatchObject({ ok: false });
      expect(f.calls).toEqual([]);
    }
  });

  it("a rule is only recognised on an INTENSIONAL SNOMED CT packet", async () => {
    const rx = await verifyPacket(
      rxPacket({ definition_type: "intensional", codes: [], consumer_ref: ruleRef() }),
      ctx(mockFetch({ rx: RX_OK })),
    );
    expect(verdict(rx)).toBe("failed");
    expect(failuresOf(rx).join(" ")).toMatch(/Only extensional value sets can be verified/);
    const ext = await verifyPacket(
      snomedPacket({ consumer_ref: ruleRef() }), // extensional with a stray rule: verified as extensional
      ctx(mockFetch({ tx: TXH })),
    );
    expect(verdict(ext)).toBe("passed");
    expect(checkOf(ext, "intensional_root_active")).toBeUndefined();
  });

  it("a rule packet that also lists individual codes fails locally", async () => {
    const f = mockFetch({ tx: TXH, expand: { "38341003": 10 } });
    const out = await verifyPacket(
      rulePacket({ codes: [{ code: "91302008", display: "Sepsis", validated: true }] }),
      ctx(f),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/must not also list individual codes/);
    expect(f.calls).toEqual([]);
  });
});

/* ================== consumer check: a dependency OR demand ================== */

describe("verifyPacket: consumer_dependencies passes on a dependency OR demand", () => {
  const noDeps = (over: Row = {}) =>
    rxPacket({ consumer_ref: { dependency_names: [], files: [] }, ...over });

  it("demand-justified: patient_impact >= 10 with no dependency passes and says why", async () => {
    const out = await verifyPacket(noDeps({ patient_impact: 10 }), ctx(mockFetch({ rx: RX_OK })));
    expect(verdict(out)).toBe("passed");
    const c = checkOf(out, "consumer_dependencies");
    expect(c).toMatchObject({ ok: true, severity: "error" });
    expect(c?.detail).toMatch(/Demand-justified: 10 patient\(s\)/);
  });

  it("9 patients and no dependency still fails as before", async () => {
    const out = await verifyPacket(noDeps({ patient_impact: 9 }), ctx(mockFetch({ rx: RX_OK })));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/No consumer dependency is recorded/);
  });

  it("neither a dependency nor any patient count fails", async () => {
    for (const impact of [undefined, 0, "x"]) {
      const out = await verifyPacket(
        noDeps({ patient_impact: impact }),
        ctx(mockFetch({ rx: RX_OK })),
      );
      expect(verdict(out)).toBe("failed");
    }
  });

  it("a valid dependency passes without any demand, and the detail names the dependency", async () => {
    const out = await verifyPacket(rxPacket({ patient_impact: 0 }), ctx(mockFetch({ rx: RX_OK })));
    expect(verdict(out)).toBe("passed");
    expect(checkOf(out, "consumer_dependencies")?.detail).toMatch(
      /1 consumer dependency exists in value_set_dependencies/,
    );
  });

  it("a dangling dependency id is rescued by demand, with a warning; without demand it fails", async () => {
    const dangling = {
      consumer_ref: { dependency_ids: ["11111111-1111-4111-8111-111111111111"] },
    };
    const rescued = await verifyPacket(
      rxPacket({ ...dangling, patient_impact: 25 }),
      ctx(mockFetch({ rx: RX_OK })),
    );
    expect(verdict(rescued)).toBe("passed");
    if (rescued.kind === "passed")
      expect(rescued.verification.warnings.join(" ")).toMatch(
        /not found in value_set_dependencies/,
      );
    const failed = await verifyPacket(
      rxPacket({ ...dangling, patient_impact: 3 }),
      ctx(mockFetch({ rx: RX_OK })),
    );
    expect(verdict(failed)).toBe("failed");
  });

  it("a failing dependency lookup is inconclusive without demand, and not needed with it", async () => {
    const broken: Partial<VerifyContext> = {
      lookupDependencies: async () => ({ ok: false, error: "db down" }),
    };
    const a = await verifyPacket(
      rxPacket({ patient_impact: 0 }),
      ctx(mockFetch({ rx: RX_OK }), broken),
    );
    expect(verdict(a)).toBe("inconclusive");
    const b = await verifyPacket(
      rxPacket({ patient_impact: 12 }),
      ctx(mockFetch({ rx: RX_OK }), broken),
    );
    expect(verdict(b)).toBe("passed");
  });
});

/* ================== UMLS code systems: ICD-10-CM, LOINC, MedDRA, HCPCS, CPT ================== */

const ICD_OK = {
  "E11.9": { name: "Type 2 diabetes mellitus without complications" },
  "E11.65": { name: "Type 2 diabetes mellitus with hyperglycemia" },
  "E10.9": { name: "Type 1 diabetes mellitus without complications" },
};

function umlsCtx(
  f: { fn: FetchLike },
  over: Partial<VerifyContext> & { maxRequests?: number | null; key?: string } = {},
): VerifyContext {
  return {
    env: makeHttpEnv({
      fetchImpl: f.fn,
      sleep: async () => {},
      rateGapMs: 0,
      now: () => Date.parse("2026-12-04T00:00:00.000Z"),
      maxRequests: over.maxRequests ?? null,
    }),
    snomed: createSnomedResolver({ fhirBase: "https://tx.example.org/r4" }),
    umls: createUmlsResolver({ apiKey: over.key ?? UMLS_KEY }),
    lookupDependencies: async (ids) => ({ ok: true, found: ids.filter((i) => i === DEP) }),
    publishedValueSets: [],
    nowIso: () => "2026-12-04T00:00:00.000Z",
    ...over,
  };
}

function umlsPacket(system: string, codes: string[], over: Row = {}): PacketForVerification {
  return rxPacket({
    title: "Diabetes",
    code_system: system,
    code_system_version: "UMLS 2026AB (ICD10CM)",
    codes: codes.map((c) => ({ code: c, display: `display of ${c}`, validated: true })),
    excluded_codes: [],
    ...over,
  });
}
const icdPacket = (codes: string[], over: Row = {}) => umlsPacket("ICD-10-CM", codes, over);
const noKey = (o: VerifyOutcome) => expect(JSON.stringify(o)).not.toContain(UMLS_KEY);

describe("verifyPacket: ICD-10-CM through UMLS", () => {
  it("an extensional set of active codes passes; the source label and version are recorded", async () => {
    const f = mockUmls({ concepts: { ICD10CM: ICD_OK } });
    const out = await verifyPacket(icdPacket(["E11.9", "E11.65"]), umlsCtx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(out.verification.versions.umls).toBe("UMLS 2026AB (ICD10CM)");
    expect(out.verification.sources.umls).toMatch(/UMLS UTS source concept lookup \(ICD10CM/);
    expect(out.verification.versions.snomed).toBeUndefined();
    expect(checkOf(out, "codes_active")).toMatchObject({ ok: true, severity: "error" });
    expect(checkOf(out, "codes_active")?.detail).toMatch(
      /All 2 code\(s\) confirmed active in ICD-10-CM/,
    );
    // one calibration lookup (the canary E11.9) + one per code; never anything else
    expect(f.conceptCalls()).toHaveLength(3);
    expect(f.calls.every((u) => u.includes("/content/current/source/ICD10CM/"))).toBe(true);
    noKey(out);
  });

  it("'ICD-10' (this app's name for ICD-10-CM) is checked the same way", async () => {
    const out = await verifyPacket(
      umlsPacket("ICD-10", ["E11.9"]),
      umlsCtx(mockUmls({ concepts: { ICD10CM: ICD_OK } })),
    );
    expect(verdict(out)).toBe("passed");
  });

  it("an OBSOLETE code fails the packet with the reason", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: { ...ICD_OK, "E10.8": { name: "Retired", obsolete: true } } },
    });
    const out = await verifyPacket(icdPacket(["E11.9", "E10.8"]), umlsCtx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(
      /1 of 2 code\(s\) are not active in ICD-10-CM: E10\.8 obsolete in ICD-10-CM \(UMLS obsolete = true\)/,
    );
  });

  it("a SUPPRESSIBLE code fails the packet with the reason", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: { ...ICD_OK, "E10.8": { name: "Hidden", suppressible: true } } },
    });
    const out = await verifyPacket(icdPacket(["E11.9", "E10.8"]), umlsCtx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/E10\.8 suppressible in ICD-10-CM/);
  });

  it("an unknown code (HTTP 404) fails the packet", async () => {
    const out = await verifyPacket(
      icdPacket(["E11.9", "Z99.99"]),
      umlsCtx(mockUmls({ concepts: { ICD10CM: ICD_OK } })),
    );
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/Z99\.99 not found in ICD-10-CM/);
  });

  it.each([
    ["without the dot", "E119"],
    ["in lower case", "e11.9"],
    ["with a trailing space of junk", "E11.9x!"],
    ["not an ICD-10-CM code at all", "250.00"],
  ])("a code %s is invalid without any request for it", async (_l, bad) => {
    const f = mockUmls({ concepts: { ICD10CM: ICD_OK } });
    const out = await verifyPacket(icdPacket(["E11.9", bad]), umlsCtx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(
      /is not a valid ICD-10-CM code \(uppercase, with the dot/,
    );
    expect(f.calls.some((u) => u.includes(encodeURIComponent(bad)))).toBe(false);
  });

  it("a response WITHOUT explicit obsolete/suppressible flags is never read as active: inconclusive", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: { ...ICD_OK, "E10.9": { name: "x", suppressible: "omit" } } },
    });
    const out = await verifyPacket(icdPacket(["E11.9", "E10.9"]), umlsCtx(f));
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(
      /did not carry explicit obsolete and suppressible flags/,
    );
  });

  it("a concept of another source, or a different ui, is an unexpected shape: inconclusive", async () => {
    const wrongSource = mockUmls({
      concepts: { ICD10CM: { ...ICD_OK, "E10.9": { name: "x", rootSource: "SNOMEDCT_US" } } },
    });
    expect(verdict(await verifyPacket(icdPacket(["E11.9", "E10.9"]), umlsCtx(wrongSource)))).toBe(
      "inconclusive",
    );
    const wrongUi = mockUmls({
      concepts: { ICD10CM: ICD_OK },
      override: (u) =>
        u.includes("/E11.65?")
          ? json(200, { result: { ui: "E11.64", name: "x", obsolete: false, suppressible: false } })
          : undefined,
    });
    expect(verdict(await verifyPacket(icdPacket(["E11.9", "E11.65"]), umlsCtx(wrongUi)))).toBe(
      "inconclusive",
    );
  });

  it("other checks still apply: a duplicate code fails before any UMLS request", async () => {
    const f = mockUmls({ concepts: { ICD10CM: ICD_OK } });
    const out = await verifyPacket(icdPacket(["E11.9", "E11.9"]), umlsCtx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/Duplicate code/);
    expect(f.calls).toEqual([]);
  });

  it("a display that differs from UMLS is a warning only", async () => {
    const out = await verifyPacket(
      icdPacket(["E11.9"], {
        codes: [{ code: "E11.9", display: "Diabetes, type 2", validated: true }],
      }),
      umlsCtx(mockUmls({ concepts: { ICD10CM: ICD_OK } })),
    );
    expect(verdict(out)).toBe("passed");
    if (out.kind === "passed") expect(out.verification.warnings.join(" ")).toMatch(/display text/);
  });

  it("with no UMLS key configured the packet keeps failing as before (no automatic verifier), and says why", async () => {
    const c = umlsCtx(mockUmls());
    delete c.umls;
    const out = await verifyPacket(icdPacket(["E11.9"]), c);
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(
      /no automatic verifier.*UMLS API key, which is not configured/,
    );
  });
});

describe("verifyPacket: LOINC, HCPCS, CPT and MedDRA through UMLS", () => {
  it("LOINC happy path (and the canary 4548-4 is the calibration lookup)", async () => {
    const f = mockUmls({
      concepts: { LNC: { "2345-7": { name: "Glucose [Mass/volume] in Serum or Plasma" } } },
    });
    const out = await verifyPacket(
      umlsPacket("LOINC", ["2345-7"], { title: "Glucose" }),
      umlsCtx(f),
    );
    expect(verdict(out)).toBe("passed");
    if (out.kind === "passed") expect(out.verification.versions.umls).toBe("UMLS 2026AB (LNC)");
    expect(f.conceptCalls()[0]).toContain("/source/LNC/4548-4?");
    expect(f.conceptCalls()[1]).toContain("/source/LNC/2345-7?");
  });

  it("HCPCS and CPT happy paths", async () => {
    const hcpcs = await verifyPacket(
      umlsPacket("HCPCS", ["G0008", "G0009"]),
      umlsCtx(
        mockUmls({
          concepts: { HCPCS: { G0009: { name: "Administration of pneumococcal vaccine" } } },
        }),
      ),
    );
    expect(verdict(hcpcs)).toBe("passed");
    const cpt = await verifyPacket(umlsPacket("CPT", ["99213"]), umlsCtx(mockUmls()));
    expect(verdict(cpt)).toBe("passed");
  });

  it("MedDRA happy path, and a malformed code fails", async () => {
    const f = mockUmls({ concepts: { MDR: { "10028813": { name: "Nausea" } } } });
    expect(verdict(await verifyPacket(umlsPacket("MedDRA", ["10028813"]), umlsCtx(f)))).toBe(
      "passed",
    );
    const bad = await verifyPacket(umlsPacket("MedDRA", ["1002881"]), umlsCtx(f));
    expect(verdict(bad)).toBe("failed");
    expect(failuresOf(bad).join(" ")).toMatch(/not a valid MedDRA code \(8 digits/);
  });

  it.each([401, 403])(
    "MedDRA with a key that is not licensed (HTTP %i): inconclusive with the license reason, NEVER failed or passed",
    async (status) => {
      const f = mockUmls({ deny: { MDR: status } });
      const out = await verifyPacket(umlsPacket("MedDRA", ["10028813"]), umlsCtx(f));
      expect(verdict(out)).toBe("inconclusive");
      expect(out.kind === "inconclusive" && out.error).toBe(
        `UMLS key is not licensed for MDR (HTTP ${status})`,
      );
      // calibration refused: no per-code request was made, and the refusal is not retried
      expect(f.conceptCalls()).toHaveLength(1);
      noKey(out);
    },
  );

  it("a refusal that appears only on a real code (the canary answered) is inconclusive, not failed", async () => {
    const f = mockUmls({
      override: (u) => (u.includes("/G0009?") ? json(403, { error: "Forbidden" }) : undefined),
    });
    const out = await verifyPacket(umlsPacket("HCPCS", ["G0008", "G0009"]), umlsCtx(f));
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/not licensed for HCPCS \(HTTP 403\)/);
  });

  it("an intensional packet of ANY UMLS system is not verifiable (hierarchy rules are off): failed, no request, even with a rule recorded", async () => {
    for (const [system, code] of [
      ["ICD-10-CM", "E11"],
      ["MedDRA", "10027599"],
      ["LOINC", "4548-4"],
      ["HCPCS", "G0008"],
      ["CPT", "99213"],
    ]) {
      const f = mockUmls();
      const out = await verifyPacket(
        umlsPacket(system, [], {
          definition_type: "intensional",
          consumer_ref: {
            dependency_ids: [DEP],
            rule: { type: "descendant-or-self", code, display: "x", expansion_total: 5 },
          },
        }),
        umlsCtx(f),
      );
      expect(verdict(out)).toBe("failed");
      expect(failuresOf(out).join(" ")).toMatch(
        /Only extensional value sets can be verified.*An intensional SNOMED CT set is verified only when/,
      );
      expect(failuresOf(out).join(" ")).not.toMatch(/ICD-10-CM or MedDRA/);
      expect(f.calls).toEqual([]);
    }
  });

  it("MedDRA never gets a hierarchy rule (VSAC cannot define an intensional MedDRA set); ICD-10-CM and LOINC stay off until a rule over them is tested in VSAC", () => {
    expect(UMLS_SYSTEMS.MDR.hierarchy).toBe(false);
    expect(UMLS_SYSTEMS.ICD10CM.hierarchy).toBe(false);
    expect(UMLS_SYSTEMS.LNC.hierarchy).toBe(false);
    expect(UMLS_SYSTEMS.HCPCS.hierarchy).toBe(false);
    expect(UMLS_SYSTEMS.CPT.hierarchy).toBe(false);
  });

  it("no UMLS system has hierarchy support switched on (VSAC's intensional support is not confirmed)", () => {
    expect(Object.values(UMLS_SYSTEMS).map((x) => [x.sab, x.hierarchy])).toEqual([
      ["ICD10CM", false],
      ["LNC", false],
      ["MDR", false],
      ["HCPCS", false],
      ["CPT", false],
    ]);
  });
});

describe("verifyPacket: UMLS trouble is inconclusive, never failed", () => {
  it.each([
    ["HTTP 429", () => json(429, null)],
    ["HTTP 503", () => json(503, null)],
    ["HTTP 500", () => json(500, null)],
    ["a network error", () => new Error("fetch failed")],
    ["a 200 with an unexpected shape", () => json(200, { hello: "world" })],
    [
      "a 200 with an unreadable body",
      () => ({
        status: 200,
        json: async () => {
          throw new Error("bad json");
        },
      }),
    ],
    ["an unexpected HTTP 400", () => json(400, { error: "bad request" })],
  ])("%s on a code -> inconclusive", async (_label, make) => {
    const f = mockUmls({
      concepts: { ICD10CM: ICD_OK },
      override: (u) => (u.includes("/E11.65?") ? (make() as never) : undefined),
    });
    const out = await verifyPacket(icdPacket(["E11.9", "E11.65"]), umlsCtx(f));
    expect(verdict(out)).toBe("inconclusive");
    noKey(out);
  });

  it("a timeout (AbortError) is inconclusive", async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    const c = umlsCtx(mockUmls());
    c.env = makeHttpEnv({ fetchImpl, sleep: async () => {}, rateGapMs: 0, timeoutMs: 5 });
    const out = await verifyPacket(icdPacket(["E11.9"]), c);
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(
      /UMLS calibration \(ICD10CM\).*timed out after 5 ms/,
    );
  });

  it("a transient answer that recovers on the retry still passes", async () => {
    let n = 0;
    const f = mockUmls({
      concepts: { ICD10CM: ICD_OK },
      override: (u) => (u.includes("/E11.65?") && n++ === 0 ? json(503, null) : undefined),
    });
    expect(verdict(await verifyPacket(icdPacket(["E11.9", "E11.65"]), umlsCtx(f)))).toBe("passed");
  });

  it("a definitive failure wins over an inconclusive lookup elsewhere (the packet cannot pass anyway)", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: ICD_OK },
      override: (u) => (u.includes("/E11.65?") ? json(503, null) : undefined),
    });
    const out = await verifyPacket(icdPacket(["E11.9", "E11.65", "Z99.99"]), umlsCtx(f));
    expect(verdict(out)).toBe("failed");
  });

  it("an exhausted request budget is inconclusive", async () => {
    const f = mockUmls({ concepts: { ICD10CM: ICD_OK } });
    const out = await verifyPacket(
      icdPacket(["E11.9", "E11.65", "E10.9"]),
      umlsCtx(f, { maxRequests: 2 }),
    );
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/budget exhausted/);
  });

  describe("calibration: a canary that is not affirmatively active makes the whole system inconclusive", () => {
    it.each([
      [
        "a canary reported obsolete",
        { concepts: { ICD10CM: { "E11.9": { name: "x", obsolete: true } } } },
      ],
      [
        "a canary reported suppressible",
        { concepts: { ICD10CM: { "E11.9": { name: "x", suppressible: true } } } },
      ],
      [
        "a canary that is unknown to the source (404)",
        { noCanaries: true, concepts: { ICD10CM: { "E11.65": ICD_OK["E11.65"] } } },
      ],
      [
        "a canary without the flags",
        { concepts: { ICD10CM: { "E11.9": { name: "x", obsolete: "omit" as const } } } },
      ],
      [
        "a canary lookup that returns 503",
        { override: (u: string) => (u.includes("/E11.9?") ? json(503, null) : undefined) },
      ],
    ])("%s -> inconclusive, not one code is judged, nothing is failed", async (_l, opts) => {
      const f = mockUmls(opts as never);
      // E10.8 would be a definitive "not found" if the source were trusted
      const out = await verifyPacket(icdPacket(["E10.8", "E11.65"]), umlsCtx(f));
      expect(verdict(out)).toBe("inconclusive");
      expect(out.kind === "inconclusive" && out.error).toMatch(/UMLS calibration \(ICD10CM\)/);
      expect(f.conceptCalls().some((u) => u.includes("/E10.8?"))).toBe(false);
    });

    it("each system has its own canary: HCPCS G0008, LOINC 4548-4, MedDRA 10019211, CPT 99213, ICD-10-CM E11.9", async () => {
      for (const [system, code, canary] of [
        ["HCPCS", "G0008", "/source/HCPCS/G0008?"],
        ["LOINC", "4548-4", "/source/LNC/4548-4?"],
        ["MedDRA", "10019211", "/source/MDR/10019211?"],
        ["CPT", "99213", "/source/CPT/99213?"],
        ["ICD-10-CM", "E11.9", "/source/ICD10CM/E11.9?"],
      ]) {
        const f = mockUmls();
        await verifyPacket(umlsPacket(system, [code]), umlsCtx(f));
        expect(f.conceptCalls()[0]).toContain(canary);
      }
    });

    it("a source is calibrated once per resolver, a transient calibration failure is not remembered", async () => {
      let down = true;
      const f = mockUmls({
        concepts: { ICD10CM: ICD_OK },
        override: (u) => (down && u.includes("/E11.9?") ? json(503, null) : undefined),
      });
      const c = umlsCtx(f);
      expect(verdict(await verifyPacket(icdPacket(["E11.65"]), c))).toBe("inconclusive");
      down = false;
      expect(verdict(await verifyPacket(icdPacket(["E11.65"]), c))).toBe("passed");
      const before = f.conceptCalls().length;
      expect(verdict(await verifyPacket(icdPacket(["E11.65"]), c))).toBe("passed");
      expect(f.conceptCalls().length - before).toBe(1); // the code only; the calibration is remembered
    });
  });

  it("at most 5 lookups are in flight at once", async () => {
    const codes = Array.from({ length: 30 }, (_, i) => `E11.${i + 10}`);
    const f = mockUmls({
      delayMs: 2,
      concepts: {
        ICD10CM: Object.fromEntries(codes.map((c) => [c, { name: `display of ${c}` }])),
      },
    });
    const out = await verifyPacket(icdPacket(codes), umlsCtx(f));
    expect(verdict(out)).toBe("passed");
    expect(f.maxInFlight()).toBeGreaterThan(1);
    expect(f.maxInFlight()).toBeLessThanOrEqual(5);
  });
});

describe("the UMLS key never leaves the module", () => {
  const leaky =
    (message: string): FetchLike =>
    async () => {
      throw new Error(message);
    };

  it("a thrown fetch error that quotes the request URL is redacted in the verdict, the outcome and the checks", async () => {
    const c = umlsCtx(mockUmls());
    c.env = makeHttpEnv({
      fetchImpl: leaky(
        `request to https://uts-ws.nlm.nih.gov/rest/content/current/source/ICD10CM/E11.9?apiKey=${UMLS_KEY} failed, reason: socket hang up`,
      ),
      sleep: async () => {},
      rateGapMs: 0,
    });
    const out = await verifyPacket(icdPacket(["E11.9"]), c);
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/apiKey=\*\*\*/);
    noKey(out);
  });

  it("a thrown error that carries the bare key (no apiKey= in front of it, URL-encoded too) is redacted", async () => {
    for (const message of [
      `unauthorized: ${UMLS_KEY}`,
      `bad credentials ${encodeURIComponent(UMLS_KEY)} rejected`,
      `Authorization: Bearer ${UMLS_KEY}`,
    ]) {
      const c = umlsCtx(mockUmls());
      c.env = makeHttpEnv({ fetchImpl: leaky(message), sleep: async () => {}, rateGapMs: 0 });
      const out = await verifyPacket(icdPacket(["E11.9"]), c);
      expect(verdict(out)).toBe("inconclusive");
      if (out.kind === "inconclusive") expect(out.error).toContain("***");
      noKey(out);
    }
  });

  it("the key is redacted from a descendants failure too", async () => {
    const src = umlsCodeSource("ICD10CM", UMLS_KEY);
    const env = makeHttpEnv({
      fetchImpl: leaky(`boom ${UMLS_KEY}`),
      sleep: async () => {},
      rateGapMs: 0,
    });
    const d = await src.descendants("E11", env);
    expect(d.outcome).toBe("inconclusive");
    expect(JSON.stringify(d)).not.toContain(UMLS_KEY);
  });

  it("redactSecrets scrubs apiKey= parameters and the literal secret (raw and encoded), and nothing else", () => {
    expect(redactSecrets(`GET /x?a=1&apiKey=${UMLS_KEY}&b=2 ${UMLS_KEY}`, [UMLS_KEY])).toBe(
      "GET /x?a=1&apiKey=*** &b=2 ***".replace("*** &", "***&"),
    );
    expect(redactSecrets("key a/b+c", ["a/b+c"])).toBe("key ***");
    expect(redactSecrets(`k ${encodeURIComponent("a/b+c")}`, ["a/b+c"])).toBe("k ***");
    expect(redactSecrets("nothing secret here", [UMLS_KEY, "", null, undefined])).toBe(
      "nothing secret here",
    );
  });

  it("no verdict, label, version or reason carries the key", async () => {
    const f = mockUmls({ concepts: { ICD10CM: ICD_OK } });
    const src = umlsCodeSource("ICD10CM", UMLS_KEY);
    const env = umlsCtx(f).env;
    const verdicts = await Promise.all(["E11.9", "Z99.99", "E119"].map((c) => src.verify(c, env)));
    expect(JSON.stringify([src.label, src.version, verdicts])).not.toContain(UMLS_KEY);
  });
});

describe("verifyPacket: an intensional ICD-10-CM / MedDRA packet with consumer_ref.rule (hierarchy support switched on)", () => {
  switchOnUmlsHierarchy();
  const RULE = {
    type: "descendant-or-self",
    code: "E11",
    display: "Type 2 diabetes mellitus",
    expansion_total: 0,
  };
  const rulePacket = (rule: Row = RULE, over: Row = {}) =>
    icdPacket([], {
      title: "Type 2 diabetes",
      definition_type: "intensional",
      consumer_ref: { dependency_names: [], dependency_ids: [DEP], rule },
      ...over,
    });
  const E11 = { ...ICD_OK, E11: { name: "Type 2 diabetes mellitus" } };

  it("passes: root active + descendants (self included) within 1..5000; records both checks", async () => {
    const f = mockUmls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 120 } });
    const out = await verifyPacket(rulePacket({ ...RULE, expansion_total: 121 }), umlsCtx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(checkOf(out, "intensional_root_active")).toMatchObject({ ok: true });
    expect(checkOf(out, "intensional_expansion")?.detail).toMatch(/expands to 121 concept/);
    expect(out.verification.warnings).toEqual([]);
    expect(out.verification.versions.umls).toBe("UMLS 2026AB (ICD10CM)");
    expect(f.descendantCalls()).toHaveLength(3); // 120 rows: 50 + 50 + 20 (a short page ends it)
    noKey(out);
  });

  it("obsolete descendants are not counted; a recorded total that drifted is a warning", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: E11 },
      descendants: { "ICD10CM:E11": { live: 10, obsolete: 7 } },
    });
    const out = await verifyPacket(rulePacket({ ...RULE, expansion_total: 99 }), umlsCtx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind !== "passed") return;
    expect(checkOf(out, "intensional_expansion")?.detail).toMatch(/expands to 11 concept/);
    expect(out.verification.warnings.join(" ")).toMatch(
      /recorded expansion total was 99 but .* 11/,
    );
  });

  it("a root with no descendants (404) expands to 1 and passes", async () => {
    const f = mockUmls({ concepts: { ICD10CM: E11 } });
    const out = await verifyPacket(rulePacket(), umlsCtx(f));
    expect(verdict(out)).toBe("passed");
    expect(checkOf(out, "intensional_expansion")?.detail).toMatch(/expands to 1 concept/);
  });

  it("4999 descendants (5000 with the root) passes; 5000 descendants (5001) fails", async () => {
    const at = mockUmls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 4999 } });
    expect(verdict(await verifyPacket(rulePacket(), umlsCtx(at)))).toBe("passed");
    const over = mockUmls({ concepts: { ICD10CM: E11 }, descendants: { "ICD10CM:E11": 5000 } });
    const out = await verifyPacket(rulePacket(), umlsCtx(over));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(/more than 5000 concepts \(5001 counted/);
  });

  it("an inactive root fails; an unknown root fails", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: { ...ICD_OK, E11: { name: "x", obsolete: true } } },
    });
    const out = await verifyPacket(rulePacket(), umlsCtx(f));
    expect(verdict(out)).toBe("failed");
    expect(failuresOf(out).join(" ")).toMatch(
      /root concept E11 is not active in ICD-10-CM: obsolete/,
    );
    expect(checkOf(out, "intensional_expansion")).toMatchObject({ ok: false });
    const unknown = await verifyPacket(
      rulePacket({ ...RULE, code: "E12" }),
      umlsCtx(mockUmls({ concepts: { ICD10CM: ICD_OK } })),
    );
    expect(verdict(unknown)).toBe("failed");
  });

  it("a pagination that never ends is inconclusive (the size is unknown), not a failure; the page count is bounded", async () => {
    const f = mockUmls({
      concepts: { ICD10CM: E11 },
      descendants: { "ICD10CM:E11": { endless: true } },
    });
    const out = await verifyPacket(rulePacket(), umlsCtx(f));
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/still going after 105 pages/);
    expect(f.descendantCalls()).toHaveLength(UMLS_DESCENDANT_MAX_PAGES);
  });

  it("a descendants error (503) is inconclusive; a refusal (403) is inconclusive, never failed", async () => {
    const e503 = mockUmls({
      concepts: { ICD10CM: E11 },
      override: (u) => (u.includes("/descendants") ? json(503, null) : undefined),
    });
    expect(verdict(await verifyPacket(rulePacket(), umlsCtx(e503)))).toBe("inconclusive");
    const e403 = mockUmls({
      concepts: { ICD10CM: E11 },
      override: (u) => (u.includes("/descendants") ? json(403, null) : undefined),
    });
    const out = await verifyPacket(rulePacket(), umlsCtx(e403));
    expect(verdict(out)).toBe("inconclusive");
    expect(out.kind === "inconclusive" && out.error).toMatch(/not licensed for ICD10CM/);
  });

  it("a rule that also lists codes, a rule with a malformed root, and a rule-less intensional packet all fail", async () => {
    const f = mockUmls({ concepts: { ICD10CM: E11 } });
    const both = await verifyPacket(
      rulePacket(RULE, { codes: [{ code: "E11.9", display: "x", validated: true }] }),
      umlsCtx(f),
    );
    expect(verdict(both)).toBe("failed");
    expect(failuresOf(both).join(" ")).toMatch(/must not also list individual codes/);
    const bad = await verifyPacket(rulePacket({ ...RULE, code: "e11" }), umlsCtx(f));
    expect(verdict(bad)).toBe("failed");
    expect(failuresOf(bad).join(" ")).toMatch(/Only extensional value sets/);
    const none = await verifyPacket(
      rulePacket(RULE, { consumer_ref: { dependency_ids: [DEP] } }),
      umlsCtx(f),
    );
    expect(failuresOf(none).join(" ")).toMatch(/Only extensional value sets/);
  });

  it("MedDRA rules work the same way", async () => {
    const f = mockUmls({
      concepts: { MDR: { "10019211": { name: "Headache" }, "10027599": { name: "Migraine" } } },
      descendants: { "MDR:10027599": 4 },
    });
    const out = await verifyPacket(
      umlsPacket("MedDRA", [], {
        title: "Migraine",
        definition_type: "intensional",
        consumer_ref: {
          dependency_ids: [DEP],
          rule: {
            type: "descendant-or-self",
            code: "10027599",
            display: "Migraine",
            expansion_total: 5,
          },
        },
      }),
      umlsCtx(f),
    );
    expect(verdict(out)).toBe("passed");
  });
});

describe("umlsSabForCodeSystem", () => {
  it("maps the packet code systems to UMLS sources", () => {
    expect(
      ["ICD-10-CM", "ICD-10", "ICD10CM", " icd 10 cm ", "LOINC", "MedDRA", "HCPCS", "CPT"].map(
        umlsSabForCodeSystem,
      ),
    ).toEqual(["ICD10CM", "ICD10CM", "ICD10CM", "ICD10CM", "LNC", "MDR", "HCPCS", "CPT"]);
    for (const other of ["RxNorm", "SNOMED CT", "ICD-10-PCS", "ICD-9-CM", "CVX", "", null])
      expect(umlsSabForCodeSystem(other)).toBeNull();
    // the existing classification is untouched
    expect(classifyCodeSystem("ICD-10")).toBe("other");
  });
});

describe("umlsCodeSource.descendants (hierarchy support switched on)", () => {
  switchOnUmlsHierarchy();
  const env = () =>
    makeHttpEnv({ fetchImpl: undefined, sleep: async () => {}, rateGapMs: 0 }) as ReturnType<
      typeof makeHttpEnv
    >;
  const withFetch = (f: { fn: FetchLike }) => ({ ...env(), fetchImpl: f.fn });

  it("pages of 50 with the page number and size in the request, stopping at the first short page", async () => {
    const f = mockUmls({ descendants: { "ICD10CM:E11": 100 } });
    const d = await umlsCodeSource("ICD10CM", UMLS_KEY).descendants("E11", withFetch(f));
    expect(d).toEqual({ outcome: "ok", count: 100 });
    // 100 rows = two full pages; a third (empty) page proves the end
    expect(f.descendantCalls()).toHaveLength(3);
    expect(f.descendantCalls()[1]).toMatch(/E11\/descendants\?pageNumber=2&pageSize=50&apiKey=/);
  });

  it("LOINC, HCPCS and CPT never have a hierarchy: never listed", async () => {
    const f = mockUmls();
    for (const sab of ["LNC", "HCPCS", "CPT"] as const) {
      const d = await umlsCodeSource(sab, UMLS_KEY).descendants("x", withFetch(f));
      expect(d.outcome).toBe("inconclusive");
    }
    expect(f.calls).toEqual([]);
  });

  it("a row without a ui, or a body without a result array, is an unexpected shape", async () => {
    const rowless = mockUmls({ override: () => json(200, { result: [{ name: "x" }] }) });
    expect(
      (await umlsCodeSource("ICD10CM", UMLS_KEY).descendants("E11", withFetch(rowless))).outcome,
    ).toBe("inconclusive");
    const bodyless = mockUmls({ override: () => json(200, { result: "NONE" }) });
    expect(
      (await umlsCodeSource("ICD10CM", UMLS_KEY).descendants("E11", withFetch(bodyless))).outcome,
    ).toBe("inconclusive");
  });

  it("a descendants page that the key may not read is unavailable", async () => {
    const f = mockUmls({ override: () => json(401, null) });
    expect(await umlsCodeSource("ICD10CM", UMLS_KEY).descendants("E11", withFetch(f))).toEqual({
      outcome: "unavailable",
      reason: "UMLS key is not licensed for ICD10CM (HTTP 401)",
    });
  });
});

/* ---- the engine pass ---- */

describe("runPacketVerificationPass: UMLS code systems", () => {
  const icdRow = (over: Row = {}) =>
    packetRow({
      title: "Diabetes",
      code_system: "ICD-10",
      code_system_version: "UMLS 2026AB (ICD10CM)",
      codes: [
        {
          code: "E11.9",
          display: "Type 2 diabetes mellitus without complications",
          validated: true,
        },
      ],
      excluded_codes: [],
      ...over,
    });
  const runUmls = (db: FakeDb, f: { fn: FetchLike }, clock: { t: number }, over: Row = {}) =>
    run(db, f as never, clock, { umlsApiKey: UMLS_KEY, ...over });

  it("a pending ICD-10 packet passes and the verification (with the UMLS source and version) is written, without the key", async () => {
    const db = passDb([icdRow()]);
    const out = await runUmls(db, mockUmls({ concepts: { ICD10CM: ICD_OK } }), { t: T0 });
    expect(out).toMatchObject({ attempted: 1, passed: 1, failed: 0, inconclusive: 0 });
    const p = packetsOf(db)[0];
    expect(p.verification_status).toBe("passed");
    expect(p.verification.versions.umls).toBe("UMLS 2026AB (ICD10CM)");
    expect(JSON.stringify(db.tables)).not.toContain(UMLS_KEY);
  });

  it("an obsolete code fails the packet", async () => {
    const db = passDb([icdRow({ codes: [{ code: "E10.8", display: "x", validated: true }] })]);
    const f = mockUmls({ concepts: { ICD10CM: { "E10.8": { name: "x", obsolete: true } } } });
    const out = await runUmls(db, f, { t: T0 });
    expect(out).toMatchObject({ failed: 1, passed: 0 });
    expect(packetsOf(db)[0].verification_status).toBe("failed");
  });

  it.each([401, 403])(
    "a key that is not licensed for the source (HTTP %i): the packet stays PENDING with last_error, never failed or passed, and the key is not written",
    async (status) => {
      const db = passDb([
        icdRow({
          code_system: "MedDRA",
          codes: [{ code: "10028813", display: "Nausea", validated: true }],
        }),
      ]);
      const f = mockUmls({ deny: { MDR: status } });
      const out = await runUmls(db, f, { t: T0 });
      expect(out).toMatchObject({ attempted: 1, passed: 0, failed: 0, inconclusive: 1 });
      const p = packetsOf(db)[0];
      expect(p.verification_status).toBe("pending");
      expect(p.verified_at).toBeNull();
      expect(p.verification.last_error).toBe(`UMLS key is not licensed for MDR (HTTP ${status})`);
      expect(logs(db)).toEqual([]); // no status change, nothing to log
      expect(JSON.stringify(db.tables)).not.toContain(UMLS_KEY);
    },
  );

  it("a UMLS outage (503) or a failed calibration writes only last_error on a pending packet", async () => {
    const db = passDb([icdRow()]);
    const f = mockUmls({ override: () => json(503, null) });
    const out = await runUmls(db, f, { t: T0 });
    expect(out).toMatchObject({ inconclusive: 1, passed: 0, failed: 0 });
    expect(packetsOf(db)[0].verification_status).toBe("pending");
    expect(packetsOf(db)[0].verification.last_error).toMatch(/UMLS calibration \(ICD10CM\)/);
  });

  it("an already FAILED packet stays failed through a refusal, with last_error recorded", async () => {
    const db = passDb([
      icdRow({
        verification_status: "failed",
        verification: { failures: ["old"], checked_at: new Date(T0 - 200 * H).toISOString() },
      }),
    ]);
    const out = await runUmls(db, mockUmls({ deny: { ICD10CM: 403 } }), { t: T0 });
    expect(out.inconclusive).toBe(1);
    expect(packetsOf(db)[0].verification_status).toBe("failed");
    expect(packetsOf(db)[0].verification.last_error).toMatch(/not licensed for ICD10CM/);
  });

  it("a thrown fetch error that quotes the key never reaches the packet or the console", async () => {
    const db = passDb([icdRow()]);
    const seen: unknown[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => seen.push(a);
    try {
      const f = mockUmls({
        override: (u) => new Error(`request to ${u} failed (apiKey=${UMLS_KEY}; also ${UMLS_KEY})`),
      });
      await runUmls(db, f, { t: T0 });
    } finally {
      console.warn = orig;
    }
    expect(JSON.stringify(db.tables)).not.toContain(UMLS_KEY);
    expect(JSON.stringify(seen)).not.toContain(UMLS_KEY);
  });

  it("with no umlsApiKey an ICD-10 packet is failed exactly as before (no automatic verifier)", async () => {
    const db = passDb([icdRow()]);
    const out = await run(db, mockUmls() as never, { t: T0 });
    expect(out).toMatchObject({ failed: 1 });
    expect(packetsOf(db)[0].verification.failures.join(" ")).toMatch(/no automatic verifier/);
  });

  it("RxNorm and SNOMED packets are unaffected by a UMLS key (their own sources answer)", async () => {
    const db = passDb([packetRow()]);
    const out = await run(db, mockFetch({ rx: RX_OK }), { t: T0 }, { umlsApiKey: UMLS_KEY });
    expect(out).toMatchObject({ passed: 1 });
    expect(packetsOf(db)[0].verification.versions.umls).toBeUndefined();
  });
});

describe("umlsCodeSource.descendants with the shipped configuration (hierarchy off)", () => {
  it("ICD-10-CM and MedDRA are never listed either: no request", async () => {
    const f = mockUmls({ descendants: { "ICD10CM:E11": 5, "MDR:10027599": 5 } });
    const env = { ...makeHttpEnv({ sleep: async () => {}, rateGapMs: 0 }), fetchImpl: f.fn };
    for (const [sab, code] of [
      ["ICD10CM", "E11"],
      ["MDR", "10027599"],
    ] as const) {
      expect((await umlsCodeSource(sab, UMLS_KEY).descendants(code, env)).outcome).toBe(
        "inconclusive",
      );
    }
    expect(f.calls).toEqual([]);
  });
});

describe("the UMLS release label", () => {
  const ATOMS = "https://uts-ws.nlm.nih.gov/rest/content/2026AB/source/ICD10CM/E11.9/atoms";

  it("is read from the release id in the links of a real response", () => {
    expect(umlsReleaseOf({ ui: "E11.9", atoms: ATOMS })).toBe("2026AB");
    // `atoms` wins; otherwise any other link of the record names it
    expect(
      umlsReleaseOf({
        atoms: "https://uts-ws.nlm.nih.gov/rest/content/2026AA/source/ICD10CM/E11.9/atoms",
        relations: ATOMS,
      }),
    ).toBe("2026AA");
    expect(
      umlsReleaseOf({
        relations: "https://uts-ws.nlm.nih.gov/rest/content/2025AA/source/X/y/relations",
      }),
    ).toBe("2025AA");
  });

  it.each([
    ["no link at all", { ui: "E11.9", name: "x" }],
    ["a link to the moving 'current' release", { atoms: ATOMS.replace("2026AB", "current") }],
    ["a release that is not nnnnAA/AB", { atoms: ATOMS.replace("2026AB", "2026AC") }],
    ["a year that is not four digits", { atoms: ATOMS.replace("2026AB", "26AB") }],
    ["a non-record", "https://uts-ws.nlm.nih.gov/rest/content/2026AB/x"],
    ["a non-string link", { atoms: 5 }],
  ])("is null for %s", (_l, record) => {
    expect(umlsReleaseOf(record)).toBeNull();
  });

  it("the calibrated source reports 'UMLS 2026AB (<SAB>)'; the fallback text keeps the check date", async () => {
    const withRelease = createUmlsResolver({ apiKey: UMLS_KEY });
    const env = umlsCtx(mockUmls()).env;
    const a = await withRelease.resolve("ICD10CM", env);
    expect(a.ok && a.source.version).toBe("UMLS 2026AB (ICD10CM)");

    for (const release of [null]) {
      const f = mockUmls({ release });
      const r = await createUmlsResolver({ apiKey: UMLS_KEY }).resolve("LNC", umlsCtx(f).env);
      expect(r.ok && r.source.version).toBe("UMLS current release (LNC) checked 2026-12-04");
    }
  });

  it("a source that was never calibrated has the dated fallback; the release is the canary's, not a later code's", async () => {
    expect(umlsCodeSource("MDR", UMLS_KEY, { now: () => T0 }).version).toBe(
      "UMLS current release (MDR) checked 2026-12-04",
    );
    const f = mockUmls({
      concepts: { ICD10CM: ICD_OK },
      override: (u) =>
        u.includes("/E11.65?")
          ? json(200, {
              result: {
                ui: "E11.65",
                name: "x",
                obsolete: false,
                suppressible: false,
                atoms: "https://uts-ws.nlm.nih.gov/rest/content/2026AA/source/ICD10CM/E11.65/atoms",
              },
            })
          : undefined,
    });
    const out = await verifyPacket(icdPacket(["E11.9", "E11.65"]), umlsCtx(f));
    expect(verdict(out)).toBe("passed");
    if (out.kind === "passed") expect(out.verification.versions.umls).toBe("UMLS 2026AB (ICD10CM)");
  });

  it("verification records the release label and raises no claimed-version warning (a release cannot be compared with a free-text claim)", async () => {
    const out = await verifyPacket(
      icdPacket(["E11.9"], { code_system_version: "ICD-10-CM FY2026" }),
      umlsCtx(mockUmls({ concepts: { ICD10CM: ICD_OK } })),
    );
    expect(verdict(out)).toBe("passed");
    if (out.kind === "passed") {
      expect(out.verification.versions.umls).toBe("UMLS 2026AB (ICD10CM)");
      expect(out.verification.warnings.join(" ")).not.toMatch(/Claimed version/);
    }
  });
});
