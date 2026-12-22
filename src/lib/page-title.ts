/** Browser tab title, the same shape on every page: "SPEHR · Nursing Board". */
export const pageTitle = (page: string) => `SPEHR · ${page}`;

/** `head` for a route that only sets its title. */
export const titleHead = (page: string) => () => ({ meta: [{ title: pageTitle(page) }] });
