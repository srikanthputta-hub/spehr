import { useEffect, useMemo, useRef, useState } from "react";
import { useHydrated } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PATIENTS_PER_NURSE } from "@/lib/house-summary";
import { STAFF_ROLES, buildRoster, type RoleKey } from "@/lib/shift-roster";
import {
  directoryRate,
  formatShiftHours,
  staffLoad,
  type DirectoryStaff,
} from "@/lib/shift-staffing";
import { cn } from "@/lib/utils";
import { Panel, TD, TH } from "./Panel";

const SHIFT_HOURS = 12;
const SHIFT_MS = SHIFT_HOURS * 3_600_000;

const ROLES: Partial<Record<RoleKey, { name: string; cap: number }>> = {
  RN: { name: "Nurse", cap: PATIENTS_PER_NURSE },
  MD: { name: "Physician", cap: 15 },
  PharmD: { name: "Pharmacist", cap: 50 },
  Lab: { name: "Laboratory", cap: 20 },
  Admin: { name: "Administration", cap: 0 },
  Finance: { name: "Finance", cap: 0 },
};

/** Shifts change every 12 hours of the UTC clock, so that every browser and facility agrees on the block. */
function shiftNow() {
  const now = Date.now();
  const block = Math.floor(now / SHIFT_MS);
  return { block, hours: (now - block * SHIFT_MS) / 3_600_000 };
}
/** The first name of a role stays on duty, as every board shows it; the other two take turns as the next shift. */
const nextIndex = (block: number) => 1 + (block % 2);

/** Who works now and next in each role, and what the patients in the house need. */
export function Staffing({
  facility,
  census,
}: {
  facility: string;
  /** Null while the patients are not known. */
  census: number | null;
}) {
  const roster = useMemo(() => buildRoster(facility), [facility]);
  const [shift, setShift] = useState(shiftNow);
  // The minutes of the shift differ between the server and the browser.
  const hydrated = useHydrated();

  const blockRef = useRef(shift.block);
  useEffect(() => {
    const tick = () => {
      const s = shiftNow();
      setShift(s);
      if (s.block === blockRef.current) return;
      blockRef.current = s.block;
      for (const role of STAFF_ROLES)
        toast(`Shift change: ${roster[role][nextIndex(s.block)]} works the next shift.`);
    };
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, [roster]);

  // Pay rates come from the staff directory, the table System administration shows under Users.
  const [staff, setStaff] = useState<DirectoryStaff[] | "failed" | null>(null);
  useEffect(() => {
    let current = true;
    setStaff(null);
    void supabase
      .from("hospital_staff")
      .select("name,role,facility_name,hourly_rate")
      .eq("facility_name", facility)
      .then(({ data, error }) => {
        if (current) setStaff(error ? "failed" : (data ?? []));
      });
    return () => {
      current = false;
    };
  }, [facility]);
  const rateOf = (name: string, role: RoleKey) => {
    if (staff === null) return "…";
    if (staff === "failed") return "Could not be read";
    const pay = directoryRate(staff, { name, role, facility });
    if (!pay) return "Not on file";
    return `$${pay.rate} an hour${pay.basis === "role" ? ", rate of the role" : ""}`;
  };

  return (
    <Panel
      title="Staffing, simulated"
      note={
        <>
          {hydrated && (
            <span className="tabular-nums">
              Shift running for{" "}
              <span title="Hours worked this shift">{formatShiftHours(shift.hours)}</span> of{" "}
              {SHIFT_HOURS}h.{" "}
            </span>
          )}
          Names and hours are made up for the training; do not staff by them.
        </>
      }
    >
      <div role="region" aria-label="Staffing, scrolls" tabIndex={0} className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              {["Role", "On duty", "Next shift", "Patients", "Needed", "Pay"].map((h) => (
                <th key={h} className={TH}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {STAFF_ROLES.map((role) => {
              const { name, cap } = ROLES[role] ?? { name: role, cap: 0 };
              const onDuty = roster[role][0];
              const load = census === null ? null : staffLoad(census, cap);
              return (
                <tr key={role}>
                  <th scope="row" className={`${TD} text-left font-normal`}>
                    {name}
                  </th>
                  <td className={`${TD} whitespace-nowrap font-semibold`}>{onDuty}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    {hydrated && roster[role][nextIndex(shift.block)]}
                  </td>
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>
                    {cap === 0
                      ? "No patients"
                      : load
                        ? `${load.assigned} of ${census}, limit ${cap}`
                        : "Not known"}
                  </td>
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>
                    {cap === 0 ? (
                      "1"
                    ) : !load ? (
                      "Not known"
                    ) : load.beyond > 0 ? (
                      <span className="font-semibold text-warning">
                        {load.needed}, {load.needed - 1} short
                      </span>
                    ) : (
                      load.needed
                    )}
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>{rateOf(onDuty, role)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
