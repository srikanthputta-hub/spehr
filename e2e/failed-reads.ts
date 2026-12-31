import { expect } from "./fixtures";
import type { Backend } from "./mock/backend";

/** Reads of these tables answer as they did when the project ran out of its data limit, until the returned function. */
export function failReads(backend: Backend, ...tables: string[]): () => void {
  const handle = backend.handle.bind(backend);
  let down = true;
  backend.handle = (req) => {
    const table = new URL(req.url).pathname.split("/").pop()!;
    return down && ["GET", "HEAD"].includes(req.method) && tables.includes(table)
      ? {
          ...handle(req),
          status: 402,
          // The answer to a count has no body, so the app gets an error without a text.
          body: req.method === "HEAD" ? "" : JSON.stringify({ message: "exceed_egress_quota" }),
        }
      : handle(req);
  };
  return () => (down = false);
}

export const DATA_LIMIT = "The database has reached its data limit.";

/** The browser itself logs the failed answers. Anything else is still a problem. */
export function expectOnlyFailedReads(problems: string[]) {
  expect(problems.splice(0).filter((p) => !p.includes("status of 402"))).toEqual([]);
}
