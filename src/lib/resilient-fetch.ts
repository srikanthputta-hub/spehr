/**
 * fetch for the Supabase client. supabase-js already repeats a table read that failed (1 s, 2 s, 4 s), but not a call to
 * an edge function, because it cannot know which ones are safe to repeat. This adds that for the functions that only
 * look things up: a request that never reached the server ("Failed to fetch"), or met a gateway error, is tried again
 * after a short wait. Everything else passes straight through, so nothing is retried twice and no write is repeated.
 */

const RETRY_STATUS = new Set([502, 503, 504]);
/** Edge functions that only look things up, so a POST to them is safe to repeat. */
const READ_ONLY_FUNCTIONS = /\/functions\/v1\/umls-proxy(\?|$)/;

export interface RetryOptions {
  /** Extra tries after the first. */
  retries?: number;
  baseDelayMs?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function isRepeatable(url: string, method: string): boolean {
  return method.toUpperCase() === "POST" && READ_ONLY_FUNCTIONS.test(url);
}

export function createResilientFetch({
  retries = 2,
  baseDelayMs = 400,
  fetchFn,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}: RetryOptions = {}): typeof fetch {
  return async (input, init) => {
    const run = fetchFn ?? fetch;
    const isRequest = typeof Request !== "undefined" && input instanceof Request;
    const url = isRequest ? input.url : String(input);
    const method = init?.method ?? (isRequest ? input.method : "GET");
    // A Request's body can be read once, so only the url + init form is repeated.
    const tries = !isRequest && isRepeatable(url, method) ? retries : 0;
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= tries;
      try {
        const res = await run(input, init);
        if (last || !RETRY_STATUS.has(res.status)) return res;
      } catch (e) {
        if (last || init?.signal?.aborted) throw e;
      }
      // 400 ms, 800 ms, … with some spread, so many tabs or panels do not all come back at once
      await sleep(baseDelayMs * 2 ** attempt * (0.75 + Math.random() * 0.5));
    }
  };
}
