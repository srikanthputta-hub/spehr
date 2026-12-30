import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAdminUnlocked, unlockAdmin, useIsItAdmin } from "@/hooks/useAdminUnlock";

export function AdminPasscodeGate({
  description,
  onUnlock,
}: {
  description: string;
  onUnlock: () => void;
}) {
  const [input, setInput] = useState("");
  const [wrong, setWrong] = useState(false);

  const unlock = () => {
    setInput("");
    if (unlockAdmin(input)) onUnlock();
    else setWrong(true);
  };

  return (
    <section className="mx-auto mt-10 w-full max-w-sm border border-line bg-surface">
      <h2 className="border-b border-line bg-surface-2 px-3 py-1.5 text-sm font-semibold text-ink">
        IT Admin Access Required
      </h2>
      <form
        className="space-y-3 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          unlock();
        }}
      >
        <p className="text-sm text-ink-2">{description}</p>
        <div>
          <label htmlFor="admin-passcode" className="mb-0.5 block text-xs font-semibold text-ink-2">
            Passcode
          </label>
          <Input
            id="admin-passcode"
            type="password"
            value={input}
            autoFocus
            aria-describedby={wrong ? "admin-passcode-error" : undefined}
            onChange={(e) => {
              setInput(e.target.value);
              setWrong(false);
            }}
          />
          {wrong && (
            <p id="admin-passcode-error" role="alert" className="mt-1 text-xs text-critical">
              Incorrect passcode.
            </p>
          )}
        </div>
        <Button type="submit">Unlock</Button>
      </form>
    </section>
  );
}

/** Mounts `children` only once unlocked, so a locked page neither renders nor fetches what is behind the gate. */
export function AdminGate({
  description,
  children,
}: {
  description: string;
  children: () => ReactNode;
}) {
  const isAdmin = useIsItAdmin();
  const [unlocked, setUnlocked] = useState(false);
  // After mount, so the server's (locked) markup matches the first client render.
  useEffect(() => setUnlocked(readAdminUnlocked()), []);
  if (unlocked || isAdmin) return <>{children()}</>;
  return (
    <main className="min-h-screen bg-background px-4">
      <AdminPasscodeGate description={description} onUnlock={() => setUnlocked(true)} />
    </main>
  );
}
