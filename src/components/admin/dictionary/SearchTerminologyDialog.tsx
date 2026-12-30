import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Field, NativeSelect } from "@/components/admin/admin-ui";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_CATEGORY, defaultUsage, lookupTerminology } from "@/lib/terminology-lookup";
import { CODE_SYSTEMS, type DictEntry } from "./code-systems";

/** The code systems UMLS can search, by the name it knows them under. VSAC entries are typed in. */
const UMLS_NAME: Record<string, string> = {
  "SNOMED CT": "SNOMED-CT",
  "ICD-10": "ICD-10-CM",
  LOINC: "LOINC",
  RxNorm: "RxNorm",
};
const EXAMPLE: Record<string, string> = { RxNorm: "ibuprofen", LOINC: "hemoglobin" };

interface Hit {
  ui: string;
  name: string;
  rootSource: string;
}
interface SearchState {
  hits: Hit[];
  message: string | null;
  /** True when UMLS did not answer and the hits come from this dictionary. */
  offline: boolean;
  busy: boolean;
}
const IDLE: SearchState = { hits: [], message: null, offline: false, busy: false };

/** Entries of this dictionary, for when UMLS does not answer. */
async function searchDictionary(system: string, q: string, reason: string): Promise<SearchState> {
  const { data, error } = await supabase
    .from("medical_terminology")
    .select("code, display, code_system")
    .eq("code_system", system)
    .ilike("display", `%${q}%`)
    .limit(25);
  const hits = (data ?? []).map((r) => ({ ui: r.code, name: r.display, rootSource: "LOCAL" }));
  return {
    hits,
    offline: true,
    busy: false,
    message: error
      ? `UMLS did not answer (${reason}), and this dictionary could not be read either.`
      : hits.length === 0
        ? `UMLS did not answer (${reason}). Nothing in this dictionary matches "${q}".`
        : null,
  };
}

async function searchUmls(system: string, q: string): Promise<SearchState> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch("/api/public/umls-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ searchTerm: q, vocabulary: UMLS_NAME[system] }),
      signal: ctrl.signal,
    });
    if ([429, 502, 503, 504].includes(r.status))
      return await searchDictionary(system, q, `HTTP ${r.status}`);
    const j = await r.json();
    if (!r.ok) return { ...IDLE, message: j?.error ?? `Lookup failed (${r.status})` };
    // UMLS answers an empty search with one hit whose code is "NONE".
    const hits = ((j?.result?.results ?? []) as Hit[]).filter((h) => h.ui && h.ui !== "NONE");
    return { ...IDLE, hits, message: hits.length === 0 ? "No matches found." : null };
  } catch (e) {
    const reason =
      e instanceof Error && e.name === "AbortError"
        ? "timeout"
        : ((e as Error)?.message ?? "error");
    return await searchDictionary(system, q, reason);
  } finally {
    clearTimeout(timer);
  }
}

interface Form {
  code: string;
  display: string;
  category: string;
  description: string;
}

/** Finds a code in UMLS and adds it to the dictionary, or adds one that is typed in. */
export function SearchTerminologyDialog({
  open,
  system: initialSystem,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  system: string;
  onOpenChange: (open: boolean) => void;
  onSaved: (entry: DictEntry) => void;
}) {
  if (!open) return null;
  return (
    <SearchForm
      initialSystem={initialSystem}
      onClose={() => onOpenChange(false)}
      onSaved={onSaved}
    />
  );
}

function SearchForm({
  initialSystem,
  onClose,
  onSaved,
}: {
  initialSystem: string;
  onClose: () => void;
  onSaved: (entry: DictEntry) => void;
}) {
  const [system, setSystem] = useState(initialSystem);
  const [form, setForm] = useState<Form>({
    code: "",
    display: "",
    category: DEFAULT_CATEGORY[initialSystem] ?? "",
    description: "",
  });
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>(IDLE);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const searchable = !!UMLS_NAME[system];

  useEffect(() => {
    const q = query.trim();
    if (!searchable || q.length < 2) {
      setSearch({ ...IDLE, message: searchable ? null : "VSAC is manual-entry only." });
      return;
    }
    let current = true;
    const timer = setTimeout(async () => {
      setSearch((s) => ({ ...s, busy: true, message: null }));
      const next = await searchUmls(system, q);
      if (current) setSearch(next);
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, system, searchable]);

  // A typed code fills the empty fields from the public lookup of its code system.
  useEffect(() => {
    const code = form.code.trim();
    setNote(code ? "Looking up the code…" : null);
    if (!code) return;
    let current = true;
    const timer = setTimeout(async () => {
      const found = await lookupTerminology(system, code).catch(() => null);
      if (!current) return;
      if (!found) {
        setNote(
          system === "VSAC"
            ? "VSAC requires manual entry: fill in the fields below."
            : "No public match. Check the code or fill in the fields.",
        );
        return;
      }
      setNote(`Matched ${system} ${code}`);
      setForm((f) => ({
        ...f,
        display: f.display.trim() ? f.display : found.display,
        category: f.category.trim() ? f.category : found.category,
        description: f.description.trim() ? f.description : found.description,
      }));
    }, 450);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [form.code, system]);

  const changeSystem = (next: string) => {
    // A category nobody typed follows the code system.
    setForm((f) =>
      f.category && f.category !== DEFAULT_CATEGORY[system]
        ? f
        : { ...f, category: DEFAULT_CATEGORY[next] ?? "" },
    );
    setSystem(next);
  };

  const save = async () => {
    const code = form.code.trim();
    const display = form.display.trim();
    if (!code || !display) {
      toast.error("Code and display name are required");
      return;
    }
    setSaving(true);
    const { data, error } = await supabase
      .from("medical_terminology")
      .upsert(
        {
          code_system: system,
          code,
          display,
          category: form.category.trim() || DEFAULT_CATEGORY[system] || null,
          description: form.description.trim() || defaultUsage(system, display),
        },
        { onConflict: "code_system,code" },
      )
      .select()
      .single();
    setSaving(false);
    if (error) {
      toast.error("Could not add terminology", { description: error.message });
      return;
    }
    toast.success("Terminology added", { description: `${system} ${code}` });
    onSaved(data);
    onClose();
  };

  return (
    <ModalDialog
      size="xl"
      title="Search Terminology"
      description="Search SNOMED CT, ICD-10, LOINC or RxNorm in UMLS. Use fills in the fields below, which you can change before saving."
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      bodyClassName="space-y-3"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save to Dictionary"}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <Field label="Code System">
          {(id) => (
            <NativeSelect
              id={id}
              className="h-8 w-full text-sm"
              value={system}
              onChange={(e) => changeSystem(e.target.value)}
            >
              {CODE_SYSTEMS.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label={`Search ${system}`}>
          {(id) => (
            <Input
              id={id}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Enter searches nothing new, and must not save a half-filled form.
              onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
              placeholder={
                searchable
                  ? `For example ${EXAMPLE[system] ?? "sepsis"}`
                  : "VSAC is manual-entry only"
              }
              disabled={!searchable}
            />
          )}
        </Field>
      </div>
      <div role="status" className="text-xs text-ink-2">
        {search.busy && "Searching…"}
        {search.offline && (
          <p className="font-semibold text-warning">
            UMLS is not reachable. These results come from this dictionary only.
          </p>
        )}
        {search.message}
      </div>
      {search.hits.length > 0 && (
        <ul className="max-h-56 overflow-y-auto border border-line">
          {search.hits.map((hit) => (
            <li
              key={`${hit.rootSource}-${hit.ui}`}
              className="flex items-center gap-3 border-b border-line px-2 py-0.5 text-sm last:border-b-0"
            >
              <span className="w-24 shrink-0 break-all tabular-nums text-ink">{hit.ui}</span>
              <span className="min-w-0 flex-1 break-words">{hit.name}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Use ${hit.ui} ${hit.name}`}
                onClick={() =>
                  setForm((f) => ({
                    code: hit.ui,
                    display: hit.name,
                    category: f.category.trim() || DEFAULT_CATEGORY[system] || "",
                    description: defaultUsage(system, hit.name),
                  }))
                }
              >
                Use
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" hint={note}>
          {(id) => (
            <Input
              id={id}
              value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
            />
          )}
        </Field>
        <Field label="Category">
          {(id) => (
            <Input
              id={id}
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            />
          )}
        </Field>
      </div>
      <Field label="Display Name">
        {(id) => (
          <Input
            id={id}
            value={form.display}
            onChange={(e) => setForm({ ...form, display: e.target.value })}
          />
        )}
      </Field>
      <Field label="Usage / Description">
        {(id) => (
          <Textarea
            id={id}
            rows={2}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        )}
      </Field>
    </ModalDialog>
  );
}
