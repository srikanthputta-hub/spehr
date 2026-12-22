import { useProblemList } from "@/lib/problem-list";
import type { PatientRecord } from "@/components/chart/types";

export function SidebarProblems({ patient }: { patient: PatientRecord }) {
  return (
    <ul className="text-[12px] text-slate-700">
      {useProblemList(patient).map((x) => (
        <li key={x.name}>{x.name}</li>
      ))}
    </ul>
  );
}
