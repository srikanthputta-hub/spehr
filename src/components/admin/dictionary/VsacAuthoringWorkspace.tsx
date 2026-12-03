import { AutoTerminologistActivity } from "@/components/admin/dictionary/AutoTerminologistActivity";
import { StewardInbox } from "@/components/admin/dictionary/StewardInbox";
import { PacketView } from "@/components/admin/dictionary/PacketView";

/**
 * Body of the "Auto Terminologist" subtab.
 *
 *  - no `packet` in the URL: Steward Inbox (with the engine-health strip), then the
 *    existing Auto Terminologist activity feed, unchanged, below it.
 *  - `packet=<slug>`: that packet's view (agent-readable, plus the human-only panel).
 */
export function VsacAuthoringWorkspace({ packetSlug }: { packetSlug?: string }) {
  if (packetSlug) return <PacketView slug={packetSlug} />;
  return (
    <div className="space-y-6">
      <StewardInbox />
      <AutoTerminologistActivity />
    </div>
  );
}
