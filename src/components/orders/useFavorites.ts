import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  asTemplate,
  loadFavorites,
  loadRecentOrders,
  removeFavorite,
  saveFavorite,
} from "@/lib/order-favorites";
import { favoriteKey, type OrderItem } from "@/lib/order-basket";

export type Favorites = {
  items: OrderItem[];
  recent: OrderItem[];
  error: string | null;
  has: (i: OrderItem) => boolean;
  toggle: (i: OrderItem) => void;
};

/** This clinician's starred orders and what they ordered lately. `signed`: changes when orders were signed. */
export function useFavorites(clinician: string, signed: unknown): Favorites {
  const [items, setItems] = useState<OrderItem[]>([]);
  const [recent, setRecent] = useState<OrderItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setItems([]);
    loadFavorites(clinician)
      .then((f) => {
        if (cancelled) return;
        setItems(f);
        setError(null);
      })
      .catch(() => !cancelled && setError("Your favourites could not be read."));
    return () => {
      cancelled = true;
    };
  }, [clinician]);

  // Someone else's orders must not be offered while this clinician's are read.
  useEffect(() => setRecent([]), [clinician]);
  const current = useRef(clinician);
  current.current = clinician;

  useEffect(() => {
    let cancelled = false;
    loadRecentOrders(clinician)
      .then((r) => !cancelled && setRecent(r))
      .catch(() => !cancelled && setRecent([]));
    return () => {
      cancelled = true;
    };
  }, [clinician, signed]);

  const keys = useMemo(() => new Set(items.map(favoriteKey)), [items]);
  const has = useCallback((i: OrderItem) => keys.has(favoriteKey(i)), [keys]);
  const toggle = useCallback(
    (i: OrderItem) => {
      const key = favoriteKey(i);
      const on = keys.has(key);
      const without = (l: OrderItem[]) => l.filter((x) => favoriteKey(x) !== key);
      setItems((l) => (on ? without(l) : [...without(l), asTemplate(i)]));
      (on ? removeFavorite : saveFavorite)(clinician, i).catch(() => {
        // Answered after the clinician changed: the list on screen is another person's.
        if (current.current === clinician)
          setItems((l) => (on ? [...without(l), asTemplate(i)] : without(l)));
        toast.error(on ? "The favourite could not be removed" : "The favourite could not be saved");
      });
    },
    [keys, clinician],
  );
  return { items, recent, error, has, toggle };
}
