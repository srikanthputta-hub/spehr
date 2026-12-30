import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, fetchWithTimeout } from "@/lib/async-timeout";
import { utcDayRange } from "@/lib/utc-day";
import { APPOINTMENT_COLUMNS, CLOSED_STATUSES, type Appointment } from "./appointments";

export type AppointmentList = "day" | "upcoming" | "history";
/** The most rows each list reads; the screen says so when a list is that long. */
export const APPOINTMENT_LIMITS: Record<AppointmentList, number> = {
  day: 500,
  upcoming: 200,
  history: 50,
};

interface Read {
  /** Which facility, or facility and day, the rows are of. */
  of: string;
  rows: Appointment[];
  error: string | null;
}

async function readList(list: AppointmentList, facility: string, day: string) {
  return fetchWithTimeout<{ data: Appointment[] | null; error: { message: string } | null }>(
    async () => {
      const all = supabase
        .from("fhir_appointments")
        .select(APPOINTMENT_COLUMNS)
        .eq("facility_name", facility);
      const closed = `(${CLOSED_STATUSES.join(",")})`;
      // The start of today, and at least six hours back, so that a visit that is under way stays on the list.
      const sixHoursAgo = new Date(Date.now() - 6 * 3_600_000).toISOString();
      const today = utcDayRange(new Date()).start;
      const range = utcDayRange(new Date(`${day}T00:00:00.000Z`));
      const { data, error } = await (
        list === "day"
          ? all
              .gte("start_time", range.start)
              .lt("start_time", range.end)
              .order("start_time", { ascending: true })
          : list === "upcoming"
            ? all
                .not("status", "in", closed)
                .gte("start_time", sixHoursAgo < today ? sixHoursAgo : today)
                .order("start_time", { ascending: true })
            : all.in("status", CLOSED_STATUSES).order("start_time", { ascending: false })
      ).limit(APPOINTMENT_LIMITS[list]);
      return { data, error };
    },
    { data: null, error: DATABASE_TIMEOUT },
  );
}

/** One day of a facility's appointments, the open ones to come, and the latest that are over; kept current. */
export function useAppointments(facility: string, day: string) {
  const [reads, setReads] = useState<Partial<Record<AppointmentList, Read>>>({});
  // The facility and day on the screen, so that a late answer for another one is not shown.
  const wantRef = useRef("");

  const load = useCallback(
    async (lists: AppointmentList[]) => {
      const want = `${facility}|${day}`;
      wantRef.current = want;
      await Promise.all(
        lists.map(async (list) => {
          const { data, error } = await readList(list, facility, day);
          if (wantRef.current !== want) return;
          const of = list === "day" ? want : facility;
          setReads((old) => ({
            ...old,
            [list]: {
              of,
              // A failed read keeps the rows that are on the screen, under the message.
              rows: data ?? (old[list]?.of === of ? old[list].rows : []),
              error: error ? `The appointments could not be read: ${error.message}` : null,
            },
          }));
        }),
      );
    },
    [facility, day],
  );

  const reload = useCallback(() => load(["day", "upcoming", "history"]), [load]);

  useEffect(() => {
    void reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ch = supabase
      .channel(`reception-appts-${facility}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "fhir_appointments",
          filter: `facility_name=eq.${facility}`,
        },
        () => {
          clearTimeout(timer);
          timer = setTimeout(() => void reload(), 300);
        },
      )
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(ch);
    };
  }, [facility, reload]);

  /** Null until the list was read for this facility and day. */
  const listOf = (list: AppointmentList): Read | null => {
    const r = reads[list];
    return r && r.of === (list === "day" ? `${facility}|${day}` : facility) ? r : null;
  };
  return { day: listOf("day"), upcoming: listOf("upcoming"), history: listOf("history"), reload };
}
