import { useCallback, useEffect, useState } from "react";
import {
  PacketApiError,
  listPackets,
  verificationColumnsExist,
  verificationSetupMissing,
  type VsacPacket,
} from "@/lib/vsac-packets";

export type PacketsState =
  | { kind: "loading" }
  | { kind: "ready"; packets: VsacPacket[] }
  /** tables, functions or verification columns missing: show "Setup not finished", never an empty board */
  | { kind: "setup"; detail: string }
  | { kind: "error"; message: string };

/** Loads every packet once, and again on `reload`. Used by the board and the attention view. */
export function usePackets(): { state: PacketsState; reload: () => void } {
  const [state, setState] = useState<PacketsState>({ kind: "loading" });

  const load = useCallback(async () => {
    try {
      const packets = await listPackets();
      // A row without `verification_status`, or an empty table whose column is missing,
      // means the Phase 1b migration is not applied. Say so; do not render an empty-looking board.
      if (verificationSetupMissing(packets)) {
        setState({ kind: "setup", detail: "verification_status is missing from the packets." });
      } else if (packets.length === 0 && !(await verificationColumnsExist())) {
        setState({ kind: "setup", detail: "column verification_status does not exist." });
      } else {
        setState({ kind: "ready", packets });
      }
    } catch (e) {
      if (e instanceof PacketApiError && e.migrationMissing) {
        setState({ kind: "setup", detail: e.message });
      } else {
        setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { state, reload: () => void load() };
}
