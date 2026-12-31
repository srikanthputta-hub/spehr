/** What to tell someone when a list could not be read. The database's own wording stays out of the page. */

type Failure = { message?: string } | string | null | undefined;

const textOf = (e: Failure) => (typeof e === "string" ? e : (e?.message ?? ""));

/** The answer to a count has no body, so its error has no text: then the status says what went wrong. */
export const countError = (r: { error: { message: string } | null; status: number }) =>
  r.error && { message: r.error.message || `HTTP ${r.status}` };

/** Why a read failed, in plain words. */
export function readFailureReason(error: Failure): string {
  const text = textOf(error);
  if (/quota|restricted|\b402\b/i.test(text)) return "The database has reached its data limit.";
  if (/failed to fetch|network|load failed|offline/i.test(text))
    return "There is no connection to the database.";
  if (/timeout|timed out|in time/i.test(text)) return "The database took too long to answer.";
  return "The database did not answer as expected.";
}

/** "The invoices could not be loaded. The database has reached its data limit." `what` starts with a capital. */
export const readFailed = (what: string, error: Failure) =>
  `${what} could not be loaded. ${readFailureReason(error)}`;
