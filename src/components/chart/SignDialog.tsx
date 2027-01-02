import { useState } from "react";
import { PenLine, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { ModalDialog } from "@/components/common/ModalDialog";
import { useSignedIn } from "@/lib/signed-in";
import { pendingStore, usePendingChanges } from "@/components/chart/pending-store";

/** Commits every unsigned change after the clinician's PIN. */
export function SignDialog({ onClose }: { onClose: () => void }) {
  const pending = usePendingChanges();
  const signer = useSignedIn();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);

  const verifyAndCommitAll = async () => {
    if (pin !== "1234") {
      setError("Invalid Signature PIN.");
      return;
    }
    setSigning(true);
    let ok = 0;
    for (const it of pendingStore.get()) {
      try {
        await it.commit(signer);
        pendingStore.remove(it.id);
        ok++;
      } catch (e) {
        toast.error(
          `Failed to sign "${it.label}": ${(e as { message?: string } | null)?.message ?? "error"}`,
        );
      }
    }
    setSigning(false);
    onClose();
    if (ok > 0) toast.success(`Signed & saved ${ok} change${ok === 1 ? "" : "s"}`);
  };

  return (
    <ModalDialog
      title="Digital Signature Verification"
      icon={<ShieldCheck className="h-4 w-4 text-foreground" />}
      size="sm"
      onClose={onClose}
    >
      <div className="space-y-3">
        <p className="text-[max(0.8125rem,11px)] text-muted-foreground">
          Enter your 4-digit clinician PIN to permanently sign and save the following unsigned
          change{pending.length === 1 ? "" : "s"} as{" "}
          <strong className="text-foreground">
            {signer.name} ({signer.role})
          </strong>
          :
        </p>
        <ul className="divide-y divide-border rounded-md border border-border bg-muted text-[max(0.75rem,11px)]">
          {pending.map((p) => (
            <li key={p.id} className="flex items-center gap-2 px-3 py-1.5">
              <PenLine className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{p.label}</span>
            </li>
          ))}
        </ul>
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
          aria-label="Clinician PIN"
          placeholder="••••"
          className="h-12 w-full rounded-md border-2 border-input bg-background px-3 text-center font-mono text-2xl tracking-[0.6em]"
        />
        {error && (
          <p role="alert" className="text-center text-[max(0.75rem,11px)] font-bold text-critical">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={() => void verifyAndCommitAll()}
          disabled={signing || pin.length !== 4}
          className="h-9 w-full rounded-md bg-emerald-700 px-3 text-[max(0.8125rem,11px)] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          {signing ? "Signing…" : "Verify & Sign"}
        </button>
      </div>
    </ModalDialog>
  );
}
