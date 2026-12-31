import { AttentionView } from "@/components/admin/dictionary/AttentionView";
import { AuthoringBoard } from "@/components/admin/dictionary/AuthoringBoard";
import { PacketView } from "@/components/admin/dictionary/PacketView";
import { ValueSetUsagePanel } from "@/components/admin/dictionary/ValueSetUsagePanel";

/**
 * Body of the "Auto Terminologist" subtab.
 *
 *  - default: the board (To author / Authored), nothing else.
 *  - `view=attention`: the human-only list of everything else that is not finished.
 *  - `packet=<slug>`: one packet. Its page is chosen from the packet itself (see `packetMode`).
 */
export function VsacAuthoringWorkspace({
  packetSlug,
  view,
}: {
  packetSlug?: string;
  view?: "attention";
}) {
  if (packetSlug) return <PacketView slug={packetSlug} />;
  if (view === "attention") return <AttentionView />;
  return (
    <div className="space-y-8">
      <AuthoringBoard />
      <ValueSetUsagePanel />
    </div>
  );
}
