import { Link } from "@tanstack/react-router";
import { formatDateTime, formatElapsed } from "@/lib/format";
import { Panel, TD, TH } from "./Panel";
import type { Backlog } from "./useHouse";

const QUEUES = {
  verify: ["Pharmacy, to verify", "/pharmacy-queue"],
  collect: ["Laboratory, to collect", "/lab-board"],
  process: ["Laboratory, in process", "/lab-board"],
  read: ["Radiology, to read", "/radiology-board"],
} as const;

/** The work that waits in the departments, with the longest wait. The numbers are those of each queue. */
export function Backlogs({ backlogs }: { backlogs: Backlog[] | null }) {
  return (
    <Panel title="Waiting work">
      <table className="w-full">
        <thead>
          <tr>
            <th className={TH}>Queue</th>
            <th className={`${TH} text-right`}>Orders</th>
            <th className={`${TH} text-right`}>Oldest</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(QUEUES) as Backlog["id"][]).map((id) => {
            const [name, to] = QUEUES[id];
            const b = backlogs?.find((x) => x.id === id);
            return (
              <tr key={id}>
                <th scope="row" className={`${TD} text-left font-normal`}>
                  <Link to={to} className="text-teal hover:underline">
                    {name}
                  </Link>
                </th>
                {b?.waiting === null ? (
                  <td colSpan={2} className={`${TD} text-right text-critical`}>
                    Could not be read
                  </td>
                ) : (
                  <>
                    <td className={`${TD} text-right font-semibold tabular-nums`}>
                      {b ? b.waiting : "…"}
                    </td>
                    <td
                      className={`${TD} whitespace-nowrap text-right tabular-nums`}
                      title={b?.oldest ? `Since ${formatDateTime(b.oldest)}` : undefined}
                    >
                      {!b ? "…" : b.waiting === 0 ? "None waits" : formatElapsed(b.oldest)}
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}
