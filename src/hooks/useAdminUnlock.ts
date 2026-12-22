import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

/**
 * The IT admin gate, shared by System Admin's Feature Controls and the internal /office page.
 *
 * SECURITY: the app has no real sign-in. Every request runs as the `anon` role, nothing writes `user_roles`, and the
 * passcode ships in the client bundle. This keeps internal screens out of a visitor's way; it does not protect the
 * data behind them, which only row-level security can do.
 */
const STORAGE_KEY = "spehr_admin_unlocked";
const PASSCODE = "1998";

/** Has this browser tab been unlocked? False on the server and when storage is blocked. */
export function readAdminUnlocked(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/** Unlocks this browser tab when the passcode is right. Blocked storage means unlocked for this view only. */
export function unlockAdmin(passcode: string): boolean {
  if (passcode.trim() !== PASSCODE) return false;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, "true");
  } catch {
    /* storage blocked */
  }
  return true;
}

/** True only for a signed-in user with the it_admin role (nobody, until real authentication exists). */
export function useIsItAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let active = true;
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!active || !user) return;
      const { data } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
      if (active) setIsAdmin((data ?? []).some((r) => String(r.role) === "it_admin"));
    })();
    return () => {
      active = false;
    };
  }, []);
  return isAdmin;
}
