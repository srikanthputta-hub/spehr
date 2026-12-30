import { randomUUID } from "node:crypto";
import { NOW } from "../env";
import { seed, type Row, type Tables } from "./data";
import { REPLIES, type RpcReplies } from "./rpc";

export type MockRequest = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | null;
};
export type MockReply = { status: number; headers: Record<string, string>; body: string };
/** A write the app made, for tests that check what was saved. */
export type Write = { method: string; table: string; rows: Row[] };

const HEADERS = {
  "content-type": "application/json",
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "*",
  "access-control-expose-headers": "content-range",
};

/** The Supabase HTTP API over tables in memory: as much of PostgREST as this app uses, and no more. */
export class Backend {
  readonly tables: Tables = seed();
  readonly writes: Write[] = [];
  readonly calls: { name: string; body: unknown }[] = [];
  /** Requests this mock has no answer for. A test fails when there are any. */
  readonly unknown: string[] = [];

  constructor(private readonly replies: RpcReplies = REPLIES) {}

  private readonly held = new Map<string, Promise<void>>();

  /** Holds back every answer about a table until the returned function is called: a slow network, on demand. */
  hold(table: string): () => void {
    let release = () => {};
    this.held.set(table, new Promise((ok) => (release = ok)));
    return release;
  }
  released(url: string): Promise<void> | undefined {
    return this.held.get(new URL(url).pathname.split("/").pop() ?? "");
  }

  private readonly broken = new Set<string>();

  /** Answers every read of a table with an error from now on. */
  fail(table: string): void {
    this.broken.add(table);
  }

  handle(req: MockRequest): MockReply {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return { status: 204, headers: HEADERS, body: "" };
    const [, area, , name = "", sub = ""] = url.pathname.split("/");
    const body = parse(req.body);
    if (area === "rest" && name === "rpc") {
      this.calls.push({ name: sub, body });
      return json(200, this.replies[sub]?.((body ?? {}) as Row) ?? null);
    }
    if (area === "rest") return this.rest(req, name, url.searchParams, body);
    if (area === "functions") {
      this.calls.push({ name, body });
      return json(200, edgeFunction(name));
    }
    if (area === "auth") return json(name === "logout" ? 204 : 401, {});
    this.unknown.push(`${req.method} ${req.url}`);
    return json(404, { message: "not mocked" });
  }

  private rest(req: MockRequest, table: string, q: URLSearchParams, body: unknown): MockReply {
    if (this.broken.has(table)) return json(500, { message: "database is down" });
    const rows = (this.tables[table] ??= []);
    const prefer = req.headers["prefer"] ?? "";
    const single = (req.headers["accept"] ?? "").includes("vnd.pgrst.object");
    const hit = rows.filter((r) => matches(r, q));

    if (req.method === "GET" || req.method === "HEAD") {
      const all = sorted(hit, q.get("order"));
      const from = Number(q.get("offset") ?? 0);
      const page = all.slice(from, q.has("limit") ? from + Number(q.get("limit")) : undefined);
      const range = page.length ? `${from}-${from + page.length - 1}` : "*";
      const reply = this.rows(page, q, single, 200);
      reply.headers["content-range"] = `${range}/${prefer.includes("count=") ? all.length : "*"}`;
      return req.method === "HEAD" ? { ...reply, body: "" } : reply;
    }

    let touched: Row[] = [];
    if (req.method === "POST") {
      const sent = (Array.isArray(body) ? body : [body]) as Row[];
      const key = (q.get("on_conflict") ?? "id").split(",");
      touched = sent.map((s) => {
        const old =
          prefer.includes("resolution=") &&
          rows.find((r) => key.every((k) => s[k] !== undefined && r[k] === s[k]));
        if (old) return Object.assign(old, s);
        const row = { id: randomUUID(), created_at: NOW, updated_at: NOW, ...s };
        rows.push(row);
        return row;
      });
    } else if (req.method === "PATCH") {
      touched = hit.map((r) => Object.assign(r, body));
    } else if (req.method === "DELETE") {
      touched = hit;
      this.tables[table] = rows.filter((r) => !hit.includes(r));
    }
    if (touched.length) this.writes.push({ method: req.method, table, rows: touched });
    const status = req.method === "POST" ? 201 : 200;
    if (prefer.includes("return=representation")) return this.rows(touched, q, single, status);
    return { status: status === 201 ? 201 : 204, headers: { ...HEADERS }, body: "" };
  }

  private rows(rows: Row[], q: URLSearchParams, single: boolean, status: number): MockReply {
    const out = rows.map((r) => project(r, q.get("select")));
    if (!single) return json(status, out);
    if (out.length === 1) return json(status, out[0]);
    return json(406, {
      code: "PGRST116",
      details: `The result contains ${out.length} rows`,
      hint: null,
      message: "Cannot coerce the result to a single JSON object",
    });
  }
}

const json = (status: number, value: unknown): MockReply => ({
  status,
  headers: { ...HEADERS },
  body: status === 204 ? "" : JSON.stringify(value),
});

function parse(body: string | null): unknown {
  try {
    return body ? JSON.parse(body) : null;
  } catch {
    return body;
  }
}

/** Only the columns asked for, so a screen that forgets one in its select shows it here too. */
function project(row: Row, select: string | null): Row {
  if (!select || select.includes("*") || select.includes("(")) return row;
  return Object.fromEntries(select.split(",").map((c) => [c.trim(), row[c.trim()] ?? null]));
}

const NOT_FILTERS = new Set(["select", "order", "limit", "offset", "on_conflict", "columns", "or"]);

function matches(row: Row, q: URLSearchParams): boolean {
  for (const [key, value] of q) {
    if (key === "or" && !splitList(value).some((c) => condition(row, c))) return false;
    if (!NOT_FILTERS.has(key) && !test(row, key, value)) return false;
  }
  return true;
}

/** One term inside or=(…): "column.op.value", or a nested and(…) / or(…). */
function condition(row: Row, term: string): boolean {
  if (term.startsWith("and(")) return splitList(term.slice(3)).every((c) => condition(row, c));
  if (term.startsWith("or(")) return splitList(term.slice(2)).some((c) => condition(row, c));
  const dot = term.indexOf(".");
  return test(row, term.slice(0, dot), term.slice(dot + 1));
}

function test(row: Row, column: string, expr: string): boolean {
  if (expr.startsWith("not.")) return !test(row, column, expr.slice(4));
  const dot = expr.indexOf(".");
  const op = expr.slice(0, dot);
  const want = unquote(expr.slice(dot + 1));
  const has = field(row, column);
  if (op === "is") return want === "null" ? has == null : String(has) === want;
  if (has == null) return false;
  if (op === "in") return splitList(want).map(unquote).includes(String(has));
  if (op === "eq") return String(has) === want;
  if (op === "neq") return String(has) !== want;
  if (op === "like" || op === "ilike") {
    const source = want.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[%*]/g, ".*");
    return new RegExp(`^${source}$`, op === "ilike" ? "is" : "s").test(String(has));
  }
  // JSON: every wanted object is part of some object in the column's list.
  if (op === "cs" && want.startsWith("["))
    return (JSON.parse(want) as Row[]).every((w) =>
      (Array.isArray(has) ? (has as Row[]) : []).some((h) =>
        Object.entries(w).every(([k, v]) => h[k] === v),
      ),
    );
  if (op === "cs" || op === "ov") {
    const items = splitList(want).map(unquote);
    const list = (has as unknown[]).map(String);
    return op === "cs" ? items.every((i) => list.includes(i)) : items.some((i) => list.includes(i));
  }
  const order = compare(has, typeof has === "number" ? Number(want) : want);
  if (op === "gt") return order > 0;
  if (op === "gte") return order >= 0;
  if (op === "lt") return order < 0;
  if (op === "lte") return order <= 0;
  throw new Error(`The Supabase mock does not know the filter "${column}=${expr}"`);
}

/** "payload->>id" reads into a JSON column, "fhir_invoices.facility_name" into an embedded row. */
const field = (row: Row, path: string): unknown =>
  path.split(/->>?|\./).reduce<unknown>((v, k) => (v as Row | null)?.[k], row);

const unquote = (s: string) => (/^".*"$/s.test(s) ? s.slice(1, -1).replace(/\\(.)/g, "$1") : s);

/** Splits "(a,b.in.(c,d),"e,f")" at its own commas. */
function splitList(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let item = "";
  for (const ch of list.replace(/^[({]|[)}]$/g, "")) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") depth++;
    if (!quoted && ch === ")") depth--;
    if (ch === "," && !quoted && depth === 0) {
      out.push(item);
      item = "";
    } else item += ch;
  }
  if (item) out.push(item);
  return out;
}

const compare = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));

function sorted(rows: Row[], order: string | null): Row[] {
  if (!order) return rows;
  const keys = order.split(",").map((k) => k.split("."));
  return [...rows].sort((a, b) => {
    for (const [column, ...how] of keys) {
      const [x, y] = [a[column], b[column]];
      const desc = how.includes("desc");
      if (x == null || y == null) {
        if (x == null && y == null) continue;
        // Postgres puts nulls last going up and first going down, unless told otherwise.
        const first = how.includes("nullsfirst") || (desc && !how.includes("nullslast"));
        return (x == null) === first ? -1 : 1;
      }
      const d = compare(x, y);
      if (d) return desc ? -d : d;
    }
    return 0;
  });
}

function edgeFunction(name: string): unknown {
  if (name === "ghost-discharge-worker") return { ok: true, discharged: 1 };
  if (name === "nlp-extract-concepts") return { concepts: [] };
  return { ok: true, results: [], entry: [] };
}
