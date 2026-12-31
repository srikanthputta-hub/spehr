/** Limits how often the same data is downloaded: each read counts against the Supabase transfer allowance. */

/** One read per key at a time, reused for `ttlMs`. A failed read (rejected, or refused by `keep`) is not kept. */
export function shareReads<T>(ttlMs: number, keep: (value: T) => boolean = () => true) {
  const held = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string, read: () => Promise<T>): Promise<T> => {
    const hit = held.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const entry = { at: Date.now(), value: read() };
    held.set(key, entry);
    const drop = () => {
      if (held.get(key) === entry) held.delete(key);
    };
    entry.value.then((v) => {
      if (!keep(v)) drop();
    }, drop);
    return entry.value;
  };
}

/** Runs `job` every `ms` while the tab is in view, and once on coming back if a turn was missed. Returns the stop. */
export function everyWhileVisible(job: () => void, ms: number): () => void {
  let missed = false;
  const id = setInterval(() => {
    if (document.visibilityState === "visible") job();
    else missed = true;
  }, ms);
  const onChange = () => {
    if (document.visibilityState !== "visible" || !missed) return;
    missed = false;
    job();
  };
  document.addEventListener("visibilitychange", onChange);
  return () => {
    clearInterval(id);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/**
 * Joins calls that come close together: the first runs at once, later ones share a single run `gapMs` after it.
 * `cancel` drops a run that is still waiting.
 */
export function atMostEvery(
  job: () => void,
  gapMs: number,
): { call: () => void; cancel: () => void } {
  let last = -Infinity;
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    waiting = null;
    last = Date.now();
    job();
  };
  return {
    call: () => {
      if (waiting) return;
      const left = last + gapMs - Date.now();
      if (left <= 0) run();
      else waiting = setTimeout(run, left);
    },
    cancel: () => {
      if (waiting) clearTimeout(waiting);
      waiting = null;
    },
  };
}
