import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { criticalText } from "@/components/chart/styles";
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
      ? `Drug-allergy: ${alert.drug ?? "medication"} and recorded ${alert.allergy_name ?? "allergy"}`
      : alert.kind === "Drug-Drug"
        ? `Drug interaction: ${[alert.drug, alert.drug_b].filter(Boolean).join(" and ")}`
        : `Safety alert: ${alert.kind}`;
  const { names, rest } = parseValueSets(alert.family);

  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-critical-line bg-critical-soft px-3 py-1 text-sm">
      <span className={criticalText}>
        <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
        {title}
      </span>
      {rest && <span className="text-ink-2">{rest}</span>}
      {names.length > 0 && (
        <span className="text-xs text-ink-2">
          Value set{names.length > 1 ? "s" : ""}: {names.join(", ")}
        </span>
      )}
      <span className="ml-auto text-xs text-ink-2">
        {alert.severity ? `${alert.severity} severity, awaiting` : "Awaiting"} review
      </span>
    </div>
  );
}
