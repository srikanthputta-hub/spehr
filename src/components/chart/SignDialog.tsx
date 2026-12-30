import { useState } from "react";
import { toast } from "sonner";
import { useShell } from "@/components/shell/shell-context";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "@/components/ui/button";
import { criticalText } from "@/components/chart/styles";
import { pendingStore, usePendingChanges } from "@/components/chart/pending-store";

/** Commits every unsigned change after the clinician's PIN. */
export function SignDialog({ onClose }: { onClose: () => void }) {
  const pending = usePendingChanges();
  const { role, staffName } = useShell();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);

  const verifyAndCommitAll = async () => {
    if (pin !== "1234") {
      setError("That PIN is not right.");
      return;
    }
    setSigning(true);
    let ok = 0;
    for (const it of pendingStore.get()) {
      try {
        await it.commit({ name: staffName, role: role.label });
        pendingStore.remove(it.id);
        ok++;
      } catch (e) {
        toast.error(
          `Could not sign "${it.label}": ${(e as { message?: string } | null)?.message ?? "error"}`,
        );
      }
    }
    setSigning(false);
    onClose();
    if (ok > 0) toast.success(`Signed ${ok} change${ok === 1 ? "" : "s"}`);
  };

  return (
    <ModalDialog
      title="Electronic signature"
      size="sm"
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => void verifyAndCommitAll()}
            disabled={signing || pin.length !== 4 || pending.length === 0}
          >
            {signing ? "Signing…" : "Sign"}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-ink">
        <p>
          Signing as{" "}
          <strong>
            {staffName} ({role.label})
          </strong>
          . A signed entry is filed in the chart.
        </p>
        <ul aria-label="To sign" className="border-y border-line">
          {pending.map((p) => (
            <li key={p.id} className="border-b border-line px-2 py-1 last:border-0">
              {p.label}
            </li>
          ))}
        </ul>
        <label className="flex items-center gap-2 font-semibold">
          Clinician PIN
          <input
            type="password"
            inputMode="numeric"
            maxLength={4}
            value={pin}
            onChange={(e) => {
              setPin(e.target.value.replace(/\D/g, "").slice(0, 4));
              setError(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && void verifyAndCommitAll()}
            autoFocus
            className="h-8 w-28 rounded-md border border-line-strong bg-surface px-2 text-center font-normal tracking-[0.4em]"
          />
        </label>
        {error && (
          <p role="alert" className={criticalText}>
            {error}
          </p>
        )}
      </div>
    </ModalDialog>
  );
}
