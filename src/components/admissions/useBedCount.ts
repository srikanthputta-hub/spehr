import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { bedTally, type BedTally } from "@/lib/desk-summary";

interface BedCount extends BedTally {
  /** The names of the available beds, "101-A". */
  free: string[];
}

/** The beds of a facility, counted; null until they were read. */
export function useBedCount(facility: string): BedCount | null {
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
