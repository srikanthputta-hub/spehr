import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { DATABASE_TIMEOUT, DEFAULT_FETCH_TIMEOUT_MS, fetchWithTimeout } from "@/lib/async-timeout";
import {
  DEFAULT_FACILITY,
  INVOICE_COLUMNS,
  chunks,
  readAllPages,
  withInvoiceChange,
  type InvoiceRow,
} from "@/lib/invoices";
import { listName, listNameOf } from "@/lib/patient-name";

/** What the account lists show of a patient, by MRN. */
export interface AccountPatient {
  name: string | null;
  first_name: string | null;
  last_name: string | null;
  insurance_provider: string | null;
  admission_time: string | null;
  discharge_time: string | null;
  diagnosis: string | null;
  chief_complaint: string | null;
}
export type AccountPatients = Record<string, AccountPatient>;

/** "Anderson, Julia", from the patient's record or else from the name on the invoice. */
export const accountName = (
  p: AccountPatient | undefined,
  onInvoice?: string | null,
  empty = "Name not recorded",
): string =>
  p?.first_name || p?.last_name ? listName(p) : listNameOf(onInvoice ?? p?.name, empty);

/** Every invoice of a facility, latest discharge first, kept current, with the patients they are for. */
export function useInvoices(facility: string) {
  const [rows, setRows] = useState<InvoiceRow[]>([]);
  const [patients, setPatients] = useState<AccountPatients>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [patientsError, setPatientsError] = useState<string | null>(null);
  // Which read is the latest, so that an answer for another facility, or an older one, is not shown.
  const readRef = useRef(0);
  // Changes that arrive while a read is on its way, to put back on top of what it returns.
  const changesRef = useRef<Parameters<typeof withInvoiceChange>[1][]>([]);

  const readPatients = useCallback(async (mrns: string[]) => {
    const pages = await Promise.all(
      chunks([...new Set(mrns.filter(Boolean))]).map((some) =>
        supabase
          .from("patients")
          .select(
            "mrn,name,first_name,last_name,insurance_provider,admission_time,discharge_time,diagnosis,chief_complaint",
          )
          .in("mrn", some),
      ),
    );
    const read: AccountPatients = {};
    const failed = pages.find((p) => p.error)?.error;
    setPatientsError(failed ? `The patients could not be read: ${failed.message}` : null);
    for (const { data } of pages) {
      for (const { mrn, ...p } of data ?? []) read[String(mrn)] = p;
    }
    setPatients((old) => ({ ...old, ...read }));
  }, []);

  /**
   * The first read of a fresh tab also waits for the client's own connection, so it gets more time, and one more try
   * when it times out or finds nothing: a facility without any invoice is rare.
   */
  const refresh = useCallback(
    async (opts?: { first?: boolean; longTimeout?: boolean }) => {
      const mine = ++readRef.current;
      changesRef.current = [];
      const read = () =>
        fetchWithTimeout(
          () =>
            readAllPages<InvoiceRow>((from, to) => {
              const q = supabase
                .from("fhir_invoices")
                .select(INVOICE_COLUMNS, from === 0 ? { count: "exact" } : undefined);
              return (
                facility === DEFAULT_FACILITY
                  ? q.or(`facility_name.eq."${facility}",facility_name.is.null`)
                  : q.eq("facility_name", facility)
              )
                .order("issued_at", { ascending: false })
                .order("id")
                .range(from, to);
            }),
          { data: null, error: DATABASE_TIMEOUT },
          opts?.first || opts?.longTimeout ? 12_000 : DEFAULT_FETCH_TIMEOUT_MS,
        );
      if (opts?.first) setLoading(true);
      let { data, error: failed } = await read();
      if (opts?.first && !data?.length && mine === readRef.current) {
        await new Promise((ok) => setTimeout(ok, 1200));
        if (mine === readRef.current) ({ data, error: failed } = await read());
      }
      if (mine !== readRef.current) return;
      const message = failed ? `Unable to load invoices: ${failed.message}` : null;
      setError(message);
      if (message) toast.error(message);
      else {
        await readPatients((data ?? []).map((r) => r.mrn));
        if (mine !== readRef.current) return;
        setRows(
          changesRef.current.reduce((all, c) => withInvoiceChange(all, c, facility), data ?? []),
        );
      }
      setLoading(false);
    },
    [facility, readPatients],
  );

  useEffect(() => {
    setRows([]);
    void refresh({ first: true });
    // A change brings the changed row with it: put that row in the list, and do not read every invoice again.
    const channel = supabase
      .channel("finance-invoices")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "fhir_invoices" },
        (change) => {
          const row = change.new as Partial<InvoiceRow>;
          const c = { eventType: change.eventType, new: row, old: change.old };
          changesRef.current.push(c);
          setRows((all) => withInvoiceChange(all, c, facility));
          if (
            change.eventType === "INSERT" &&
            row.mrn &&
            (row.facility_name ?? DEFAULT_FACILITY) === facility
          )
            void readPatients([row.mrn]);
        },
      )
      .subscribe();
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- a counter, not an element
      readRef.current++;
      supabase.removeChannel(channel);
    };
  }, [facility, refresh, readPatients]);

  // Latest discharge first; a patient without one goes last, and equal ones by issue time. The coverage check takes the
  // first invoice of a patient as the current one.
  const invoices = useMemo(() => {
    const at = (v: string | null | undefined) => (v ? new Date(v).getTime() : 0);
    return [...rows].sort(
      (a, b) =>
        at(patients[b.mrn]?.discharge_time) - at(patients[a.mrn]?.discharge_time) ||
        at(b.issued_at) - at(a.issued_at),
    );
  }, [rows, patients]);

  return { invoices, patients, loading, error, patientsError, refresh };
}
