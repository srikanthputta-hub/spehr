import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Loader2, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { reconcileOrphanedBeds } from "@/lib/admit-patient";
import { loadPublishedValueSetsForConsumer } from "@/lib/value-set-registry";
import { ISOLATION_SET, withAttributes } from "@/lib/value-set-attributes";
import { InfoHint } from "@/components/ui/info-hint";
import { useVisibilityRefetch } from "@/hooks/useVisibilityRefetch";

interface BedRow {
  id: string;
  facility_name: string;
  room_number: string;
  bed_letter: string;
  status: string;
  current_patient_mrn: string | null;
  status_updated_at: string | null;
}

type PatientNameMap = Record<string, string>;

// Phase 4 — Auto Admin isolation precaution flag. Non-blocking: badge only.
type PrecautionMap = Record<string, string>; // mrn -> precaution type label

const CLEAN_PHASE_MS = 45_000;

function bedTone(status: string): { wrap: string; label: string; dot: string } {
  const s = status.toLowerCase();
  if (s.startsWith("available"))
    return {
      wrap: "bg-emerald-50 border-emerald-300",
      label: "text-emerald-800",
      dot: "bg-emerald-500",
    };
  if (s.startsWith("occupied"))
    return { wrap: "bg-sky-50 border-sky-300", label: "text-sky-800", dot: "bg-sky-500" };
  if (s.startsWith("cleaning") || s.includes("deep cleaning") || s.startsWith("discharged"))
    return {
      wrap: "bg-amber-50 border-amber-300",
      label: "text-amber-900",
      dot: "bg-amber-500 animate-pulse",
    };
  if (s.startsWith("disinfecting"))
    return {
      wrap: "bg-violet-50 border-violet-300",
      label: "text-violet-800",
      dot: "bg-violet-500 animate-pulse",
    };
  if (s.startsWith("making bed"))
    return {
      wrap: "bg-teal-50 border-teal-300",
      label: "text-teal-800",
      dot: "bg-teal-500 animate-pulse",
    };
  return { wrap: "bg-slate-50 border-slate-300", label: "text-slate-700", dot: "bg-slate-400" };
}

function CleaningMeter({ status, updatedAt }: { status: string; updatedAt: string | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  if (!updatedAt) return null;
  const elapsed = Math.max(0, now - new Date(updatedAt).getTime());
  const pct = Math.min(100, (elapsed / CLEAN_PHASE_MS) * 100);
  const remain = Math.max(0, Math.ceil((CLEAN_PHASE_MS - elapsed) / 1000));
  const s = status.toLowerCase();
  const isClean =
    s.startsWith("cleaning") || s.includes("deep cleaning") || s.startsWith("discharged");
  const isDis = s.startsWith("disinfecting");
  const isMaking = s.startsWith("making bed");
  if (!isClean && !isDis && !isMaking) return null;
  const barColor = isClean ? "bg-amber-500" : isDis ? "bg-violet-500" : "bg-teal-500";
  const label = isClean ? "Cleaning" : isDis ? "Disinfecting" : "Making Bed";
  return (
    <div className="mt-2">
      <div className="h-1.5 w-full bg-white/60 rounded overflow-hidden">
        <div className={`h-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 text-[10px] font-mono tabular-nums text-slate-600">
        {label} · {remain}s remaining
      </div>
    </div>
  );
}

export function BedManagementBoard({
  facility,
  onClose,
}: {
  facility: string;
  onClose: () => void;
}) {
  const [beds, setBeds] = useState<BedRow[]>([]);
  const [names, setNames] = useState<PatientNameMap>({});
  const [precautions, setPrecautions] = useState<PrecautionMap>({});
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();
  const cancelledRef = useRef(false);

  const load = useCallback(async () => {
    const cancelled = cancelledRef.current;
    await reconcileOrphanedBeds(facility).catch(() => {});
    const { data } = await supabase
      .from("bed_management")
      .select(
        "id, facility_name, room_number, bed_letter, status, current_patient_mrn, status_updated_at",
      )
      .eq("facility_name", facility)
      .order("room_number", { ascending: true })
      .order("bed_letter", { ascending: true })
      .limit(20);
    if (cancelled) return;
    setBeds((data ?? []) as BedRow[]);
    setLoading(false);
    const mrns = (data ?? []).map((b) => b.current_patient_mrn).filter((m): m is string => !!m);
    if (mrns.length) {
      const { data: pts } = await supabase
        .from("patients")
        .select("mrn, first_name, last_name")
        .in("mrn", mrns);
      if (cancelled) return;
      const map: PatientNameMap = {};
      for (const p of pts ?? []) {
        map[p.mrn as string] = `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim();
      }
      setNames(map);
      // Best-effort precaution lookup — never blocks bed board rendering.
      try {
        const hits = await loadPublishedValueSetsForConsumer({
          consumer: "Auto Admin — Isolation/Status Flags",
        });
        const iso = hits.find((h) => h.value_set_name === "Isolation Precaution Diagnoses");
        type PrecautionCode = { code: string; display?: string; precaution_type?: string };
        const codes: PrecautionCode[] = Array.isArray(iso?.row?.codes)
          ? (iso.row.codes as PrecautionCode[])
          : [];
        if (codes.length && mrns.length) {
          const { data: conds } = await supabase
            .from("conditions")
            .select("mrn, snomed_code")
            .in("mrn", mrns);
          const codeMap = new Map(codes.map((c) => [c.code, c]));
          const pmap: PrecautionMap = {};
          for (const c of conds ?? []) {
            const hit = codeMap.get(String(c.snomed_code));
            if (hit && !pmap[c.mrn])
              pmap[c.mrn] = withAttributes(ISOLATION_SET, hit).precaution_type ?? "Contact";
          }
          if (!cancelledRef.current) setPrecautions(pmap);
        }
      } catch {
        /* silent — banner is informational */
      }
    } else {
      setNames({});
      setPrecautions({});
    }
  }, [facility]);

  useEffect(() => {
    cancelledRef.current = false;
    load();
    let ch: ReturnType<typeof supabase.channel> | null = null;
    // Guards against tearing the same channel down twice. removeChannel()
    // calls unsubscribe() -> leave(), which asynchronously re-invokes this
    // same subscribe() callback with status "CLOSED" once the server acks
    // the leave. Without this guard, reacting to CLOSED by calling
    // removeChannel() again re-entered that same unsubscribe/leave/CLOSED
    // chain indefinitely — a RangeError: Maximum call stack size exceeded
    // that reproduced specifically when quickly opening/closing this board
    // (mount immediately followed by the cleanup's own removeChannel call).
    let tornDown = false;
    const teardown = (channel: ReturnType<typeof supabase.channel>) => {
      if (tornDown) return;
      tornDown = true;
      try {
        supabase.removeChannel(channel);
      } catch {
        /* ignore */
      }
    };
    const buildChannel = () => {
      tornDown = false;
      const channel = supabase
        .channel(`bed-board-${facility}-${Date.now()}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "bed_management",
            filter: `facility_name=eq.${facility}`,
          },
          () => load(),
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "patients",
            filter: `facility_name=eq.${facility}`,
          },
          () => load(),
        )
        .subscribe((status) => {
          // CLOSED is the terminal state reached both after a genuine
          // realtime failure AND after our own teardown()/effect-cleanup
          // intentionally closes the channel (e.g. on unmount). It must
          // NOT trigger another teardown+rebuild here — doing so is what
          // caused the infinite recursion above. Only CHANNEL_ERROR and
          // TIMED_OUT are real, unprompted failures worth self-healing.
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            teardown(channel);
            if (ch === channel && !cancelledRef.current) {
              ch = buildChannel();
              // Also do an immediate catch-up fetch in case we missed events.
              load();
            }
          }
        });
      return channel;
    };
    ch = buildChannel();
    // Staleness-safety-net only: the realtime channel above (buildChannel)
    // already delivers live updates. Loosened 4s -> 15s to cut Supabase
    // egress (Free-plan bandwidth quota mitigation).
    const poll = setInterval(load, 15_000);
    return () => {
      cancelledRef.current = true;
      if (ch) teardown(ch);
      clearInterval(poll);
    };
  }, [facility, load]);

  useVisibilityRefetch(load);

  const counts = useMemo(() => {
    const c = { available: 0, occupied: 0, cleaning: 0, disinfecting: 0, makingBed: 0 };
    for (const b of beds) {
      const s = b.status.toLowerCase();
      if (s.startsWith("available")) c.available++;
      else if (s.startsWith("occupied")) c.occupied++;
      else if (
        s.startsWith("cleaning") ||
        s.includes("deep cleaning") ||
        s.startsWith("discharged")
      )
        c.cleaning++;
      else if (s.startsWith("disinfecting")) c.disinfecting++;
      else if (s.startsWith("making bed")) c.makingBed++;
    }
    return c;
  }, [beds]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex flex-col">
      <div className="flex items-center justify-between px-6 h-14 border-b border-slate-700 bg-[#0c2340] text-white">
        <div>
          <div className="text-[10px] uppercase tracking-[0.24em] text-white/55">
            Unit Bed Allocation
          </div>
          <div className="text-base font-semibold">{facility} — Floor Bed Board</div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Available {counts.available}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-sky-400" /> Occupied {counts.occupied}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> Cleaning {counts.cleaning}
            <InfoHint text="Phase 1 of the 3-phase turnover cycle (45 seconds). Terminal wipe-down of high-touch surfaces immediately after discharge before the bed can be disinfected." />
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-violet-400" /> Disinfecting{" "}
            {counts.disinfecting}
            <InfoHint text="Phase 2 of the 3-phase turnover cycle (45 seconds). Hospital-grade disinfectant applied to the mattress, rails and equipment surfaces (extended protocol for isolation-precaution patients)." />
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-teal-400" /> Making Bed {counts.makingBed}
            <InfoHint text="Phase 3 of the 3-phase turnover cycle (45 seconds). Fresh linens, pillows and privacy curtain are set up. Bed auto-flips to Available when this phase completes." />
          </span>
          <button
            onClick={onClose}
            className="ml-2 inline-flex items-center gap-1 rounded-md bg-white/10 hover:bg-white/20 px-3 h-8 text-xs font-semibold"
          >
            <X className="h-3.5 w-3.5" /> Close
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-auto bg-slate-100 p-6">
        {loading ? (
          <div className="grid place-items-center h-full text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 max-w-[1400px] mx-auto">
            {beds.map((b) => {
              const tone = bedTone(b.status);
              const isOccupied =
                b.status.toLowerCase().startsWith("occupied") && b.current_patient_mrn;
              const handleClick = () => {
                if (!isOccupied || !b.current_patient_mrn) return;
                onClose();
                navigate({ to: "/patient/$mrn", params: { mrn: b.current_patient_mrn } }).catch(
                  () => {},
                );
              };
              return (
                <div
                  key={b.id}
                  onClick={handleClick}
                  className={`rounded-xl border-2 ${tone.wrap} p-4 shadow-sm ${isOccupied ? "cursor-pointer hover:shadow-md hover:scale-[1.01] transition" : ""}`}
                  title={isOccupied ? `Open chart · ${b.current_patient_mrn}` : undefined}
                >
                  <div className="flex items-center justify-between">
                    <div className="font-mono font-bold text-slate-900 text-lg tabular-nums">
                      {b.room_number}-{b.bed_letter}
                    </div>
                    <span className={`h-2.5 w-2.5 rounded-full ${tone.dot}`} />
                  </div>
                  <div
                    className={`mt-1 text-[11px] font-semibold uppercase tracking-wider ${tone.label}`}
                  >
                    {b.status}
                  </div>
                  <div className="mt-2 text-xs text-slate-700 min-h-[18px] font-mono">
                    {b.current_patient_mrn ? (
                      <span className="flex items-center gap-1.5 flex-wrap">
                        <span className="underline decoration-dotted">{b.current_patient_mrn}</span>
                        {names[b.current_patient_mrn] && (
                          <span className="font-sans font-medium text-slate-900">
                            · {names[b.current_patient_mrn]}
                          </span>
                        )}
                        {precautions[b.current_patient_mrn] && (
                          <span className="inline-flex items-center gap-1">
                            <span className="inline-flex items-center rounded-full bg-amber-200 text-amber-900 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider">
                              {precautions[b.current_patient_mrn]}
                            </span>
                            <InfoHint text="Isolation precaution: this patient's SNOMED conditions match the published Isolation Precautions value set. When they discharge, the bed will require the extended Disinfecting protocol before returning to Available." />
                          </span>
                        )}
                      </span>
                    ) : (
                      "—"
                    )}
                  </div>
                  <CleaningMeter status={b.status} updatedAt={b.status_updated_at} />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
