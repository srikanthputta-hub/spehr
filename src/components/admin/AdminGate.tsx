import { useEffect, useState, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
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
    <div className="flex items-center justify-center py-16">
      <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white shadow-sm px-6 py-8 text-center">
        <div className="mx-auto mb-4 grid place-items-center h-12 w-12 rounded-full bg-slate-100 text-slate-500">
          <Lock className="h-5 w-5" />
        </div>
        <h2 className="text-base font-semibold text-slate-900">IT Admin Access Required</h2>
        <p className="mt-2 text-xs text-slate-500">{description}</p>
        <div className="mt-5 space-y-2 text-left">
          <input
            type="password"
            aria-label="Passcode"
            value={input}
            autoFocus
            onChange={(e) => {
              setInput(e.target.value);
              setWrong(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") unlock();
            }}
            placeholder="Passcode"
            className="w-full h-10 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 outline-none hover:border-[#2d8a9e] focus:border-[#2d8a9e] focus:ring-2 focus:ring-[#2d8a9e]/30"
          />
          {wrong && <p className="text-[11px] font-medium text-red-600">Incorrect passcode.</p>}
        </div>
        <Button onClick={unlock} className="mt-4 w-full">
          Unlock
        </Button>
      </div>
    </div>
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
    <main className="min-h-screen bg-slate-50 px-4">
      <AdminPasscodeGate description={description} onUnlock={() => setUnlocked(true)} />
    </main>
  );
}
