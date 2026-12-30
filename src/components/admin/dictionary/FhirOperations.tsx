import { useState } from "react";
import { toast } from "sonner";
import { CodeBox, Field, NativeSelect } from "@/components/admin/admin-ui";
import { downloadText } from "@/components/admin/download";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toCsv } from "@/lib/data-table";
import { VOCABS, askCrosswalk } from "./crosswalk";
import { toFhirExpansion, type ValueSet } from "./library/value-set";

function CopyJson({ text }: { text: string }) {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => toast.success("JSON copied"),
          () => toast.error("Copy failed"),
        )
      }
    >
      Copy JSON
    </Button>
  );
}

/** ValueSet/$expand on a set of the library: its codes as the FHIR resource another system would receive. */
export function ExpandOperation({ sets }: { sets: ValueSet[] }) {
  const [setId, setSetId] = useState("");
  const [filter, setFilter] = useState("");
  const [count, setCount] = useState(20);
  const [answer, setAnswer] = useState<ReturnType<typeof toFhirExpansion> | null>(null);
  const names = [...sets].sort((a, b) => a.name.localeCompare(b.name));
  const chosen = names.find((s) => s.id === setId) ?? names[0];

  const run = () => {
    const f = filter.trim().toLowerCase();
    const codes = chosen.codes.filter((c) => `${c.code} ${c.display}`.toLowerCase().includes(f));
    const all = toFhirExpansion({ ...chosen, codes });
    // `total` is every match, also when only the first ones are sent.
    setAnswer({
      ...all,
      expansion: { ...all.expansion, contains: all.expansion.contains.slice(0, count) },
    });
  };
  const exportCsv = () => {
    if (!answer) return;
    const rows = answer.expansion.contains.map((c) => [c.code, c.display, c.system]);
    downloadText(
      `${chosen.name}-expansion.csv`,
      toCsv(["code", "display", "system"], rows),
      "text/csv",
    );
  };

  return (
    <div className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Value Set">
          {(id) => (
            <NativeSelect
              id={id}
              className="h-8 w-72 text-sm"
              value={chosen?.id ?? ""}
              onChange={(e) => setSetId(e.target.value)}
            >
              {names.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label="Filter (optional)">
          {(id) => <Input id={id} value={filter} onChange={(e) => setFilter(e.target.value)} />}
        </Field>
        <Field label="Count">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              className="w-20"
              value={count}
              onChange={(e) => setCount(Math.max(1, Number(e.target.value)))}
            />
          )}
        </Field>
        <Button onClick={run} disabled={!chosen}>
          Execute $expand
        </Button>
      </div>
      {answer && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span role="status">
              Returned {answer.expansion.contains.length} of {answer.expansion.total} concepts
            </span>
            <Button size="sm" variant="outline" onClick={exportCsv}>
              CSV
            </Button>
            <CopyJson text={JSON.stringify(answer, null, 2)} />
          </div>
          <CodeBox text={JSON.stringify(answer, null, 2)} />
        </>
      )}
    </div>
  );
}

/** ConceptMap/$translate: one code in another code system, as a FHIR Parameters resource. */
export function TranslateOperation() {
  const [from, setFrom] = useState(VOCABS[0]);
  const [to, setTo] = useState(VOCABS[1]);
  const [code, setCode] = useState("422504002");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    try {
      const [first] = (await askCrosswalk(from.label, code.trim(), to.label)).matches;
      const match = first && {
        name: "match",
        part: [
          {
            name: "equivalence",
            valueCode: first.source === "UMLS" ? "equivalent" : "relatedto",
          },
          { name: "source", valueString: first.source },
          {
            name: "concept",
            valueCoding: { system: to.uri, code: first.code, display: first.name },
          },
        ],
      };
      setAnswer(
        JSON.stringify(
          {
            resourceType: "Parameters",
            parameter: [{ name: "result", valueBoolean: !!first }, ...(match ? [match] : [])],
          },
          null,
          2,
        ),
      );
    } catch (e) {
      toast.error("Not translated", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 px-3 py-2">
      <div className="flex flex-wrap items-end gap-2">
        <VocabularySelect label="Source System" value={from} onChange={setFrom} />
        <Field label="Source Code">
          {(id) => <Input id={id} value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        <VocabularySelect label="Target System" value={to} onChange={setTo} />
        <Button onClick={() => void run()} disabled={busy || !code.trim()}>
          {busy ? "Asking…" : "Execute $translate"}
        </Button>
      </div>
      {answer && (
        <>
          <CopyJson text={answer} />
          <CodeBox text={answer} />
        </>
      )}
    </div>
  );
}

type Vocabulary = (typeof VOCABS)[number];

export function VocabularySelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Vocabulary;
  onChange: (v: Vocabulary) => void;
}) {
  return (
    <Field label={label}>
      {(id) => (
        <NativeSelect
          id={id}
          className="h-8 w-36 text-sm"
          value={value.label}
          onChange={(e) => onChange(VOCABS.find((v) => v.label === e.target.value) ?? value)}
        >
          {VOCABS.map((v) => (
            <option key={v.label}>{v.label}</option>
          ))}
        </NativeSelect>
      )}
    </Field>
  );
}
