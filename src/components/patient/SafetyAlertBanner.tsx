import { useEffect, useState } from "react";
import { AlertOctagon } from "lucide-react";
import { criticalText } from "@/components/chart/styles";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";

function parseValueSets(family: string | null): { names: string[]; rest: string } {
  if (!family) return { names: [], rest: "" };
  const m = family.match(/^(.*?)\s*·\s*Value Sets:\s*([^[]+?)\s*(\[.*)?$/);
  if (!m) return { names: [], rest: family };
  const names = m[2]!
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return { names, rest: `${m[1]}${m[3] ? " " + m[3] : ""}`.trim() };
}

type SafetyAlert = {
  id: string;
  kind: string;
  drug: string | null;
  drug_b: string | null;
  allergy_name: string | null;
  family: string | null;
  severity: string | null;
  status: string;
  created_at: string;
};

export default function SafetyAlertBanner({ mrn }: { mrn: string }) {
  const [alert, setAlert] = useState<SafetyAlert | null>(null);

  useEffect(() => {
    if (!mrn) return;
    let cancelled = false;
    const load = async () => {
      const { data } = await supabase
        .from("clinical_safety_alerts")
        .select("id, kind, drug, drug_b, allergy_name, family, severity, status, created_at")
        .eq("mrn", mrn)
        .eq("status", "Pending Review")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!cancelled) setAlert(data as SafetyAlert | null);
    };
    load();
    const channel = supabase
      .channel(`safety-alert-banner-${mrn}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "clinical_safety_alerts", filter: `mrn=eq.${mrn}` },
        () => load(),
      )
      .subscribe();
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [mrn]);

  if (!alert) return null;

  const title =
    alert.kind === "Drug-Allergy"
      ? `Drug-Allergy Conflict — ${alert.drug ?? "Medication"} vs. ${alert.allergy_name ?? "known allergy"}`
      : alert.kind === "Drug-Drug"
        ? `Drug-Drug Interaction — ${alert.drug ?? ""} + ${alert.drug_b ?? ""}`
        : `Clinical Safety Alert — ${alert.kind}`;

  return (
    <div className="flex items-start gap-2 rounded-md border border-critical bg-critical-soft px-3 py-2.5 text-[max(0.8125rem,11px)] text-foreground shadow-sm">
      <AlertOctagon className="mt-0.5 h-4 w-4 flex-none text-critical animate-pulse" />
      <div className="min-w-0 flex-1">
        <span className={cn("text-[11px] uppercase tracking-wide", criticalText)}>
          ⚠ Active Safety Alert{alert.severity ? ` · ${alert.severity.toUpperCase()} SEVERITY` : ""}
        </span>
        <div className="font-semibold mt-0.5">{title}</div>
        {alert.family &&
          (() => {
            const { names, rest } = parseValueSets(alert.family);
            return (
              <>
                <div className="mt-0.5 text-[max(0.75rem,11px)]">{rest}</div>
                {names.length > 0 && (
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                    <span className="font-semibold uppercase tracking-wider">
                      Triggered by value set{names.length > 1 ? "s" : ""}:
                    </span>
                    {names.map((n) => (
                      <span
                        key={n}
                        className="rounded border border-critical/50 bg-card px-1.5 py-0.5 font-mono"
                      >
                        {n}
                      </span>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        <div className="mt-1 text-[11px]">
          Pending clinical review — see Medical Dictionary → Safety Alerts to override or reject.
        </div>
      </div>
    </div>
  );
}
