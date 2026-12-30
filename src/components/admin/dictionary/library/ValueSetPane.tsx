import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CodeBox, Field, NativeSelect } from "@/components/admin/admin-ui";
import { downloadFhir } from "@/components/admin/download";
import { DetailSection } from "@/components/common/WorkQueue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { formatDateTime } from "@/lib/format";
import { isSpehrLocalOid } from "@/lib/value-set-registry";
import {
  LIBRARY_ACTOR,
  STATUS_LABEL,
  fhirUrlOf,
  slugOf,
  toFhirExpansion,
  toFhirValueSet,
  typeLabel,
  vocabularyOf,
  type ValueSet,
  type ValueSetStatus,
} from "./value-set";

const TAB =
  "rounded-none border-b-2 border-transparent px-2 py-1 text-xs data-[state=active]:border-teal data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:shadow-none";

/** One value set: its codes, the groupings that hold it, its rule, its metadata and its FHIR resource. */
export function ValueSetPane({ set, actions }: { set: ValueSet; actions: ReactNode }) {
  return (
    <div>
      <div className="border-b border-line px-3 py-2">
        <h2 className="break-words text-base font-semibold text-ink">{set.name}</h2>
        <p className="break-all text-xs text-ink-2">
          OID {set.oid ?? "not recorded"}
          {isSpehrLocalOid(set.oid) && ", given by SPEHR and not registered in VSAC"}
        </p>
        <p className="text-xs text-ink-2">
          {STATUS_LABEL[set.status]}, {typeLabel(set.type).toLowerCase()}, version{" "}
          {set.version ?? "1.0.0"}, updated {formatDateTime(set.updated_at)}
        </p>
        <div className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">{actions}</div>
      </div>
      <Tabs defaultValue="members">
        <TabsList className="h-auto w-full flex-wrap justify-start rounded-none border-b border-line bg-transparent p-0 px-1">
          <TabsTrigger className={TAB} value="members">
            Concept Members
          </TabsTrigger>
          <TabsTrigger className={TAB} value="memberOf">
            Member Of
          </TabsTrigger>
          {set.type === "intensional" && (
            <TabsTrigger className={TAB} value="rule">
              Rule Editor
            </TabsTrigger>
          )}
          <TabsTrigger className={TAB} value="meta">
            Metadata
          </TabsTrigger>
          <TabsTrigger className={TAB} value="fhir">
            FHIR Preview
          </TabsTrigger>
        </TabsList>
        <TabsContent className="mt-0" value="members">
          <Members set={set} />
        </TabsContent>
        <TabsContent className="mt-0" value="memberOf">
          <MemberOf set={set} />
        </TabsContent>
        {set.type === "intensional" && (
          <TabsContent className="mt-0" value="rule">
            <RuleEditor set={set} />
          </TabsContent>
        )}
        <TabsContent className="mt-0" value="meta">
          <Metadata set={set} />
        </TabsContent>
        <TabsContent className="mt-0" value="fhir">
          <FhirPreview set={set} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Members({ set }: { set: ValueSet }) {
  const cell = "border-b border-line px-3 py-0.5";
  return (
    <>
      {set.type === "intensional" && (
        <p className="border-b border-line px-3 py-1.5 text-xs text-ink-2">
          A rule makes this list. The codes below are those stored when it was last expanded.
        </p>
      )}
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Codes of {set.name}</caption>
        <thead className="bg-surface-3 text-xs">
          <tr>
            <th scope="col" className={`${cell} font-semibold`}>
              Code
            </th>
            <th scope="col" className={`${cell} font-semibold`}>
              Display
            </th>
            <th scope="col" className={`${cell} font-semibold`}>
              Vocabulary
            </th>
          </tr>
        </thead>
        <tbody>
          {set.codes.map((c, i) => (
            <tr key={`${c.code}-${i}`} className="hover:bg-teal-soft">
              <td className={`${cell} break-all tabular-nums text-ink`}>{c.code}</td>
              <td className={cell}>{c.display}</td>
              <td className={`${cell} text-ink-3`}>{vocabularyOf(c, set) ?? "Not recorded"}</td>
            </tr>
          ))}
          {set.codes.length === 0 && (
            <tr>
              <td colSpan={3} className={`${cell} text-ink-3`}>
                No codes are stored in this set.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}

type Grouping = { id: string; name: string; oid: string | null; status: string };

function MemberOf({ set }: { set: ValueSet }) {
  const [groupings, setGroupings] = useState<Grouping[] | "failed" | null>(null);
  useEffect(() => {
    let current = true;
    setGroupings(null);
    void supabase
      .from("custom_value_sets")
      .select("id, name, oid, status, grouping_members")
      .eq("type", "grouping")
      .then(({ data, error }) => {
        if (!current) return;
        setGroupings(
          error
            ? "failed"
            : data.filter((g) =>
                (Array.isArray(g.grouping_members) ? g.grouping_members : []).some(
                  (m) => (m as { valueSetId?: string } | null)?.valueSetId === set.id,
                ),
              ),
        );
      });
    return () => {
      current = false;
    };
  }, [set.id]);

  return (
    <DetailSection title="Grouping value sets that hold this set">
      {groupings === null ? (
        <p className="text-ink-3">Loading…</p>
      ) : groupings === "failed" ? (
        <p role="alert" className="text-critical">
          Could not read the grouping value sets.
        </p>
      ) : groupings.length === 0 ? (
        <p className="text-ink-3">Not a member of any grouping value set.</p>
      ) : (
        <ul>
          {groupings.map((g) => (
            <li key={g.id} className="py-0.5">
              <span className="font-semibold">{g.name}</span>{" "}
              <span className="break-all text-xs text-ink-2">
                {STATUS_LABEL[g.status as ValueSetStatus] ?? g.status}, OID{" "}
                {g.oid ?? "not recorded"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </DetailSection>
  );
}

function RuleEditor({ set }: { set: ValueSet }) {
  const saved = set.intensional_rule ?? {};
  const [root, setRoot] = useState(saved.rootConcept ?? "");
  const [rootName, setRootName] = useState(saved.rootDisplay ?? "");
  const [include, setInclude] = useState(saved.include === "children" ? "children" : "descendants");
  const [exclude, setExclude] = useState(
    Array.isArray(saved.exclude) ? saved.exclude.join(", ") : (saved.exclude ?? ""),
  );
  const [activeOnly, setActiveOnly] = useState(saved.activeOnly !== false);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const preview = async () => {
    if (!root && !rootName) {
      toast.error("Set a root concept first");
      return;
    }
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("umls-proxy", {
        body: {
          action: "search",
          params: { string: rootName || root, sabs: "SNOMEDCT_US", pageSize: 50 },
        },
      });
      if (error) throw error;
      setCount(data?.result?.recCount ?? data?.result?.results?.length ?? 0);
    } catch (e) {
      setCount(null);
      toast.error("Could not search SNOMED CT", {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    const { error } = await supabase
      .from("custom_value_sets")
      .update({
        intensional_rule: {
          rootConcept: root,
          rootDisplay: rootName,
          include,
          exclude: exclude
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          activeOnly,
        },
        updated_at: new Date().toISOString(),
      })
      .eq("id", set.id);
    setBusy(false);
    if (error) toast.error("Rule not saved", { description: error.message });
    else toast.success("Rule saved");
  };

  return (
    <div className="space-y-2 px-3 py-2">
      <Field label="Root Concept Code">
        {(id) => (
          <Input
            id={id}
            value={root}
            onChange={(e) => setRoot(e.target.value)}
            placeholder="For example 22298006"
          />
        )}
      </Field>
      <Field label="Root Concept Name">
        {(id) => (
          <Input
            id={id}
            value={rootName}
            onChange={(e) => setRootName(e.target.value)}
            placeholder="For example Myocardial infarction"
          />
        )}
      </Field>
      <Field label="Include">
        {(id) => (
          <NativeSelect
            id={id}
            className="h-8 w-full text-sm"
            value={include}
            onChange={(e) => setInclude(e.target.value)}
          >
            <option value="descendants">All descendants</option>
            <option value="children">Direct children only</option>
          </NativeSelect>
        )}
      </Field>
      <Field label="Exclude concepts (comma-separated codes)">
        {(id) => <Input id={id} value={exclude} onChange={(e) => setExclude(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-sm text-ink-2">
        <input
          type="checkbox"
          className="accent-teal"
          checked={activeOnly}
          onChange={(e) => setActiveOnly(e.target.checked)}
        />
        Active concepts only
      </label>
      {count !== null && (
        <p role="status" className="text-sm">
          A search for this root concept finds {count} concepts in SNOMED CT.
        </p>
      )}
      <div className="flex gap-1.5">
        <Button size="sm" onClick={() => void save()} disabled={busy}>
          Save Rule
        </Button>
        <Button size="sm" variant="outline" onClick={() => void preview()} disabled={busy}>
          Preview Expansion
        </Button>
      </div>
    </div>
  );
}

const BINDINGS = [
  ["required", "Required"],
  ["preferred", "Preferred"],
  ["extensible", "Extensible"],
  ["example", "Example"],
];
const USES = ["CDS", "Quality Measure", "Population Health", "Billing", "Research"];

function Metadata({ set }: { set: ValueSet }) {
  const [purpose, setPurpose] = useState(set.description ?? "");
  const [binding, setBinding] = useState(set.binding_strength ?? "preferred");
  const [use, setUse] = useState(set.clinical_application ?? "");
  const [version, setVersion] = useState(set.version ?? "1.0.0");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    const at = new Date().toISOString();
    const { error } = await supabase
      .from("custom_value_sets")
      .update({
        description: purpose,
        binding_strength: binding,
        clinical_application: use,
        version,
        fhir_url: fhirUrlOf(set),
        change_history: [
          ...set.change_history,
          {
            at,
            actor: LIBRARY_ACTOR,
            change: `Metadata updated (binding=${binding}, version=${version})`,
          },
        ] as unknown as Json,
        updated_at: at,
      })
      .eq("id", set.id);
    setBusy(false);
    if (error) toast.error("Metadata not saved", { description: error.message });
    else toast.success("Metadata saved");
  };

  return (
    <>
      <div className="space-y-2 border-b border-line px-3 py-2">
        <Field label="Purpose / Use Case">
          {(id) => (
            <Textarea
              id={id}
              rows={3}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="HL7 Binding Strength">
            {(id) => (
              <NativeSelect
                id={id}
                className="h-8 w-full text-sm"
                value={binding}
                onChange={(e) => setBinding(e.target.value)}
              >
                {BINDINGS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Clinical Application">
            {(id) => (
              <NativeSelect
                id={id}
                className="h-8 w-full text-sm"
                value={use}
                onChange={(e) => setUse(e.target.value)}
              >
                {!use && <option value="">Not recorded</option>}
                {use && !USES.includes(use) && <option>{use}</option>}
                {USES.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field label="Version">
            {(id) => <Input id={id} value={version} onChange={(e) => setVersion(e.target.value)} />}
          </Field>
          <div>
            <div className="mb-0.5 text-xs font-semibold text-ink-2">Steward</div>
            <p className="py-1 text-sm">{set.steward ?? "Not recorded"}</p>
          </div>
        </div>
        <div>
          <div className="text-xs font-semibold text-ink-2">FHIR address</div>
          <p className="break-all text-sm">{fhirUrlOf(set)}</p>
        </div>
        <Button size="sm" onClick={() => void save()} disabled={busy}>
          {busy ? "Saving…" : "Save Metadata"}
        </Button>
      </div>
      <DetailSection title="Change History">
        {set.change_history.length === 0 ? (
          <p className="text-ink-3">No changes recorded yet.</p>
        ) : (
          <ul>
            {[...set.change_history].reverse().map((h, i) => (
              <li key={i} className="py-0.5">
                <span className="text-xs text-ink-2">
                  {formatDateTime(h.at)}
                  {h.actor && `, ${h.actor}`}
                </span>
                <span className="block break-words">{h.change}</span>
              </li>
            ))}
          </ul>
        )}
      </DetailSection>
    </>
  );
}

function FhirPreview({ set }: { set: ValueSet }) {
  const [expanded, setExpanded] = useState(false);
  const json = JSON.stringify(expanded ? toFhirExpansion(set) : toFhirValueSet(set), null, 2);
  return (
    <div className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigator.clipboard.writeText(json).then(
              () => toast.success("JSON copied"),
              () => toast.error("Copy failed"),
            )
          }
        >
          Copy JSON
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => downloadFhir(`${slugOf(set.name)}.json`, toFhirValueSet(set))}
        >
          Download .json
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={expanded}
          onClick={() => setExpanded((on) => !on)}
        >
          {expanded ? "Show the definition" : "$expand"}
        </Button>
      </div>
      <p className="text-xs text-ink-2">
        {expanded
          ? `The expansion: ${set.codes.length} concepts stored in the library.`
          : "The definition of the set."}
      </p>
      <CodeBox text={json} className="max-h-[50vh]" />
    </div>
  );
}
