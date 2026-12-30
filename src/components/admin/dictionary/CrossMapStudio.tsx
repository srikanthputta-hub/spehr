import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CodeBox, Field } from "@/components/admin/admin-ui";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { ActivityLog, logActivity } from "./activity-log";
import { REFERENCE_CROSSWALKS, VOCABS, askCrosswalk, vocabToSab } from "./crosswalk";
import { TranslateOperation, VocabularySelect } from "./FhirOperations";

type MapMatch = {
  equivalence: string;
  mapType: string;
  code: string;
  display: string;
  system: string;
  cui: string;
  source: string;
};

type BatchRow = {
  sourceCode: string;
  targetCode: string;
  targetDisplay: string;
  equivalence: string;
  source: string;
};

/** One mapping, in the words of the tables below. */
type Mapping = {
  code: string;
  name: string;
  from: string;
  cui: string;
  target: string;
  targetName: string;
  to: string;
  map: string;
  source?: string;
};

const MAPPING_COLUMNS: DataTableColumn<Mapping>[] = [
  {
    id: "code",
    header: "Source Code",
    value: (m) => m.code,
    className: "text-ink",
    hideable: false,
  },
  { id: "name", header: "Source Name", value: (m) => m.name },
  { id: "from", header: "From", value: (m) => m.from, className: "whitespace-nowrap" },
  { id: "cui", header: "CUI", value: (m) => m.cui || "None" },
  {
    id: "target",
    header: "Target Code",
    value: (m) => m.target,
    className: "font-semibold text-ink",
    hideable: false,
  },
  { id: "targetName", header: "Target Name", value: (m) => m.targetName },
  { id: "to", header: "To", value: (m) => m.to, className: "whitespace-nowrap" },
  { id: "map", header: "Map Type", value: (m) => m.map },
];
const RESULT_COLUMNS: DataTableColumn<Mapping>[] = [
  ...MAPPING_COLUMNS,
  { id: "source", header: "Source", value: (m) => m.source },
];
const BATCH_COLUMNS: DataTableColumn<BatchRow>[] = [
  { id: "code", header: "Source Code", value: (r) => r.sourceCode, className: "text-ink" },
  {
    id: "target",
    header: "Target Code",
    value: (r) => r.targetCode,
    className: "font-semibold text-ink",
  },
  { id: "name", header: "Target Display", value: (r) => r.targetDisplay },
  {
    id: "equivalence",
    header: "Equivalence",
    value: (r) => (r.equivalence === "relatedto" ? "related to" : r.equivalence),
  },
  { id: "source", header: "Source", value: (r) => r.source || "None" },
];
const REFERENCE: Mapping[] = REFERENCE_CROSSWALKS.map((r) => ({
  code: r.src,
  name: r.srcName,
  from: r.srcVocab,
  cui: r.cui,
  target: r.tgt,
  targetName: r.tgtName,
  to: r.tgtVocab,
  map: r.map,
}));

const headCls =
  "flex flex-wrap items-center gap-x-2 border-b border-line bg-surface-3 px-3 py-1 text-sm font-semibold text-ink";

/** Translates codes between code systems, one at a time or as a list. */
export function CrossMapStudio() {
  const [src, setSrc] = useState(VOCABS[0]);
  const [tgt, setTgt] = useState(VOCABS[1]);
  const [code, setCode] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{
    matches: MapMatch[];
    conceptMap: object;
    sourceCode: string;
    sourceName: string;
    sourceVocab: string;
    targetVocab: string;
  } | null>(null);
  const [batchText, setBatchText] = useState("");
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchResults, setBatchResults] = useState<BatchRow[]>([]);

  // The Live Terminology Matrix sends the code to translate.
  useEffect(() => {
    const onPrefill = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      if (d.sourceVocab) {
        const match = VOCABS.find(
          (v) => v.label === d.sourceVocab || v.label.startsWith(d.sourceVocab),
        );
        if (match) setSrc(match);
      }
      if (d.targetVocab) {
        const match = VOCABS.find(
          (v) => v.label === d.targetVocab || v.label.startsWith(d.targetVocab),
        );
        if (match) setTgt(match);
      }
      if (d.code) setCode(String(d.code));
    };
    window.addEventListener("spehr:crossmap-prefill", onPrefill);
    return () => window.removeEventListener("spehr:crossmap-prefill", onPrefill);
  }, []);

  const translate = async () => {
    if (!code.trim()) return toast.error("Enter a source code");
    setRunning(true);
    try {
      const cross = await askCrosswalk(src.label, code.trim(), tgt.label);
      // Resolve source display name + CUI (validate against source vocab)
      let sourceDisplayName = code.trim();
      let sourceCui = "";
      try {
        const { data: vd } = await supabase.functions.invoke("umls-proxy", {
          body: {
            action: "validate",
            params: { code: code.trim(), sab: vocabToSab(src.label) },
          },
        });
        const resolvedName =
          vd?.result?.name ||
          vd?.result?.display ||
          (Array.isArray(vd?.matches) ? vd.matches[0]?.name : null) ||
          null;
        if (resolvedName) sourceDisplayName = resolvedName;
        sourceCui =
          vd?.result?.ui ||
          vd?.result?.cui ||
          (Array.isArray(vd?.matches) ? vd.matches[0]?.ui || vd.matches[0]?.cui : "") ||
          "";
      } catch {
        /* fall back to code */
      }

      if (sourceDisplayName === code.trim() && cross.sourceName) {
        sourceDisplayName = cross.sourceName;
      }
      const matches: MapMatch[] = cross.matches.map((m) => {
        const rawMap = m.mapType ?? "Equivalent";
        return {
          equivalence: m.source === "UMLS" ? "equivalent" : "relatedto",
          mapType: rawMap.charAt(0).toUpperCase() + rawMap.slice(1),
          code: m.code,
          display: m.name,
          system: tgt.uri,
          cui: m.cui || (m.source === "UMLS" ? sourceCui : ""),
          source: m.source,
        };
      });

      const conceptMapId = `${src.label}-to-${tgt.label}-${code.trim()}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const conceptMap = {
        resourceType: "ConceptMap",
        id: conceptMapId,
        sourceUri: src.uri,
        targetUri: tgt.uri,
        group: [
          {
            source: src.uri,
            target: tgt.uri,
            element: [
              {
                code: code.trim(),
                display: sourceDisplayName || code.trim(),
                target: matches.map((m) => ({
                  code: m.code,
                  display: m.display,
                  equivalence: m.equivalence,
                })),
              },
            ],
          },
        ],
      };
      setResult({
        matches,
        conceptMap,
        sourceCode: code.trim(),
        sourceName: sourceDisplayName || code.trim(),
        sourceVocab: src.label,
        targetVocab: tgt.label,
      });
      toast.success(`${matches.length} match(es)`);
      logActivity(
        "crossmap",
        "translated",
        `Translated ${code.trim()} (${src.label} → ${tgt.label}) — ${matches.length} match(es)`,
      );
    } catch (e) {
      toast.error("Not translated", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setRunning(false);
    }
  };

  const runBatch = async () => {
    const codes = [
      ...new Set(
        batchText
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    if (codes.length === 0) return toast.error("Paste codes (one per line)");
    setBatchRunning(true);
    setBatchResults([]);
    try {
      const rows: BatchRow[] = [];
      for (const c of codes) {
        try {
          const first = (await askCrosswalk(src.label, c, tgt.label)).matches[0];
          if (first) {
            rows.push({
              sourceCode: c,
              targetCode: first.code,
              targetDisplay: first.name,
              equivalence: first.source === "UMLS" ? "equivalent" : "relatedto",
              source: first.source,
            });
          } else {
            rows.push({
              sourceCode: c,
              targetCode: "None",
              targetDisplay: "No match",
              equivalence: "none",
              source: "",
            });
          }
        } catch {
          rows.push({
            sourceCode: c,
            targetCode: "None",
            targetDisplay: "Could not be looked up",
            equivalence: "error",
            source: "",
          });
        }
      }
      setBatchResults(rows);
      toast.success(`Resolved ${rows.length} code(s)`);
      logActivity(
        "crossmap",
        "batch_crosswalk",
        `Batch crosswalk: ${rows.length} code(s) ${src.label} → ${tgt.label}`,
      );
    } finally {
      setBatchRunning(false);
    }
  };

  const found: Mapping[] = result
    ? result.matches.map((m) => ({
        code: result.sourceCode,
        name: result.sourceName,
        from: result.sourceVocab,
        cui: m.cui,
        target: m.code,
        targetName: m.display,
        to: result.targetVocab,
        map: m.mapType,
        source: m.source,
      }))
    : [];
  const json = result && JSON.stringify(result.conceptMap, null, 2);

  return (
    <div>
      <section aria-label="Translate a code" className="border-b border-line bg-surface">
        <form
          className="flex flex-wrap items-end gap-2 px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!running) void translate();
          }}
        >
          <VocabularySelect label="Source Vocabulary" value={src} onChange={setSrc} />
          <Field label="Concept">
            {(id) => (
              <Input
                id={id}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Source code, for example 422504002"
                className="w-72 max-w-full"
              />
            )}
          </Field>
          <VocabularySelect label="Target Vocabulary" value={tgt} onChange={setTgt} />
          <Button type="submit" disabled={running}>
            {running ? "Translating…" : "Translate"}
          </Button>
          <span className="self-center">
            <InfoHint text="Mappings come from the UMLS Metathesaurus. When it has none, SPEHR's own SNOMED CT and ICD-10-CM map is used and named as the source." />
          </span>
        </form>
        {result && (
          <div className="border-t border-line">
            <DataTable
              id="crosswalk-result"
              label={`${result.sourceCode} from ${result.sourceVocab} to ${result.targetVocab}`}
              columns={RESULT_COLUMNS}
              rows={found}
              rowKey={(m) => m.target}
              toolbar={
                <span className="text-xs text-ink-2">
                  {result.sourceVocab} {result.sourceCode} to {result.targetVocab}
                </span>
              }
              empty={
                <p className="px-3 py-2 text-sm">
                  No crosswalk found in the UMLS Metathesaurus or the local map.
                </p>
              }
            />
            <details className="border-t border-line px-3 py-1.5 text-sm">
              <summary className="cursor-pointer text-teal">View FHIR ConceptMap JSON</summary>
              <div className="mt-1.5 space-y-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void navigator.clipboard.writeText(json ?? "").then(
                      () => toast.success("JSON copied"),
                      () => toast.error("Copy failed"),
                    )
                  }
                >
                  Copy
                </Button>
                <CodeBox text={json ?? ""} />
              </div>
            </details>
          </div>
        )}
      </section>

      <section aria-labelledby="batch-crosswalk" className="border-b border-line bg-surface">
        <h2 id="batch-crosswalk" className={headCls}>
          Batch Crosswalk
          <span className="font-normal text-ink-2">
            {src.label} to {tgt.label}
          </span>
        </h2>
        <div className="flex flex-wrap items-end gap-2 px-3 py-2">
          <Textarea
            aria-label="Codes to translate, one per line"
            value={batchText}
            onChange={(e) => setBatchText(e.target.value)}
            rows={3}
            className="w-72 max-w-full"
            placeholder={"22298006\n422504002\n233604007"}
          />
          <Button onClick={() => void runBatch()} disabled={batchRunning}>
            {batchRunning ? "Translating…" : "Run Batch Crosswalk"}
          </Button>
        </div>
        {batchResults.length > 0 && (
          <DataTable
            id="crosswalk-batch"
            label="Batch crosswalk results"
            className="border-t border-line"
            columns={BATCH_COLUMNS}
            rows={batchResults}
            rowKey={(r) => r.sourceCode}
            csvName={`crosswalk-${src.label}-to-${tgt.label}`}
            empty={null}
          />
        )}
      </section>

      <section aria-labelledby="crosswalk-library" className="border-b border-line bg-surface">
        <h2 id="crosswalk-library" className={headCls}>
          Common crosswalks
        </h2>
        <DataTable
          id="crosswalk-reference"
          label="Common crosswalks"
          columns={MAPPING_COLUMNS}
          rows={REFERENCE}
          rowKey={(m) => m.code}
          filter="Find code or name"
          defaultDensity="compact"
          empty={null}
        />
      </section>

      <ActivityLog feature="crossmap" title="Cross-Map Activity Log" />
      <details className="border-b border-line bg-surface">
        <summary className="cursor-pointer bg-surface-3 px-3 py-1 text-sm font-semibold text-ink">
          FHIR operation ConceptMap/$translate
        </summary>
        <TranslateOperation />
      </details>
    </div>
  );
}
