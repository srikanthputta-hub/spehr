import { useEffect, useState } from "react";
import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { AdmitForm } from "@/components/admissions/admit/AdmitForm";
import { BedBoard } from "@/components/admissions/BedBoard";
import { DeskHome } from "@/components/admissions/DeskHome";
import { PatientCensus } from "@/components/admissions/PatientCensus";
import { Scheduling } from "@/components/admissions/Scheduling";
import { BoardHeader } from "@/components/BoardShell";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { admitPatient, type AdmitInput, type AdmitResult } from "@/lib/admit-patient";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { bedTally, type BedTally } from "@/lib/desk-summary";
import { useActiveStaff, useFacility } from "@/lib/facility-context";
import { titleHead } from "@/lib/page-title";

const TITLES = {
  admit: "Admit patient",
  roster: "Patient census",
  scheduling: "Scheduling",
  beds: "Bed management",
} as const;
type DeskTab = keyof typeof TITLES;

export const Route = createFileRoute("/admissions-board")({
  head: titleHead("Admissions Desk"),
  // ?tab=admit|roster|scheduling|beds, which the navigation rail links to. Anything else is the desk's home.
  validateSearch: (search: Record<string, unknown>): { tab?: DeskTab; bed?: string } => ({
    tab: (Object.keys(TITLES) as DeskTab[]).find((t) => t === search.tab),
    // The bed an admission from the bed board is for.
    bed: typeof search.bed === "string" ? search.bed : undefined,
  }),
  component: AdmissionsBoard,
});

interface BedCount extends BedTally {
  /** The names of the available beds, "101-A". */
  free: string[];
}

/** The beds of a facility, counted; null until they were read. */
function useBedCount(facility: string): BedCount | null {
  const [count, setCount] = useState<BedCount | null>(null);
  useEffect(() => {
    let current = true;
    setCount(null);
    const load = async () => {
      const { data } = await fetchWithTimeout<{
        data: { status: string | null; room_number: string; bed_letter: string }[] | null;
        error: { message: string } | null;
      }>(
        async () => {
          const res = await supabase
            .from("bed_management")
            .select("status, room_number, bed_letter")
            .eq("facility_name", facility);
          return { data: res.data, error: res.error };
        },
        { data: null, error: DATABASE_TIMEOUT },
      );
      if (!current || !data) return;
      const free = data
        .filter((b) => b.status === "Available")
        .map((b) => `${b.room_number}-${b.bed_letter}`)
        .sort();
      setCount({ ...bedTally(data.map((b) => b.status)), free });
    };
    void load();
    const ch = supabase
      .channel(`reception-bed-count-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bed_management",
          filter: `facility_name=eq.${facility}`,
        },
        () => void load(),
      )
      .subscribe();
    return () => {
      current = false;
      supabase.removeChannel(ch);
    };
  }, [facility]);
  return count;
}

function AdmissionsBoard() {
  const { facility } = useFacility();
  const staff = useActiveStaff("Reception");
  const { tab, bed } = Route.useSearch();
  const navigate = Route.useNavigate();
  const beds = useBedCount(facility);
  const setTab = (next: DeskTab, toBed?: string) =>
    void navigate({ search: { tab: next, bed: toBed } });

  const handleAdmit = async (input: AdmitInput): Promise<AdmitResult> => {
    // Beds that could not be counted do not stop an admission: it looks for a free bed itself.
    if (beds && beds.available === 0) {
      const error = `None of the ${beds.total} beds at ${facility} is free. The patient waits in the lounge until a bed is released.`;
      toast.error("No free bed", { description: error });
      return { ok: false, error };
    }
    const res = await admitPatient(facility, input);
    if (!res.ok) {
      toast.error("Could not admit patient", { description: res.error });
      return res;
    }
    toast.success("Patient admitted", {
      description: `${res.patient?.first_name} ${res.patient?.last_name} · ${res.patient?.mrn}`,
    });
    setTab("roster");
    return res;
  };

  return (
    <main className="min-h-screen bg-background">
      <BoardHeader
        title={tab ? TITLES[tab] : "Admissions Desk"}
        subtitle={`On duty: ${staff.name} · ${beds ? `${beds.available} of ${beds.total} beds free` : "Beds not counted yet"}`}
        actions={
          tab !== "admit" && (
            <Button
              size="sm"
              variant={tab === "scheduling" ? "outline" : "default"}
              onClick={() => setTab("admit")}
            >
              Admit patient
            </Button>
          )
        }
      />
      {!tab && <DeskHome facility={facility} onOpen={setTab} />}
      {/* Stays mounted, so that the search and the place in the list are kept from tab to tab. */}
      <div hidden={tab !== "roster"}>
        <PatientCensus facility={facility} />
      </div>
      {tab === "scheduling" && (
        <ClientOnly>
          <Scheduling facility={facility} />
        </ClientOnly>
      )}
      {tab === "beds" && (
        <BedBoard
          facility={facility}
          onOpenChart={(mrn) => void navigate({ to: "/patient/$mrn", params: { mrn } })}
          onAdmit={(free) => setTab("admit", free)}
        />
      )}
      {tab === "admit" && (
        <AdmitForm
          initialBed={bed}
          openBeds={beds?.free ?? []}
          onCancel={() => setTab("roster")}
          onSubmit={handleAdmit}
        />
      )}
    </main>
  );
}
