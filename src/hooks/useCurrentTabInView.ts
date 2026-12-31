import { useEffect, useRef } from "react";

/**
 * On a phone a tab row scrolls sideways, and the open tab can lie outside it (a link to ?tab=scheduling). This brings
 * the tab marked aria-current="page" into the row. Only the row scrolls, never the page.
 */
export function useCurrentTabInView<T extends HTMLElement>(current: string | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const row = ref.current;
    const tab = row?.querySelector('[aria-current="page"]');
    if (!row || !tab) return;
    const r = row.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    row.scrollLeft += t.left - r.left - (r.width - t.width) / 2;
  }, [current]);
  return ref;
}
