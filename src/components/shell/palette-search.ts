import { patientSearchFilters } from "@/lib/appointment-booking";
import type { NavModule } from "./nav-config";

/** The patient columns the palette reads. */
export interface PatientHit {
  mrn: string;
  first_name: string | null;
  last_name: string | null;
  dob: string | null;
  age: number | null;
  gender: string | null;
  diagnosis: string | null;
  chief_complaint: string | null;
  room: string | null;
  facility_name: string | null;
  status: string | null;
}

export const PATIENT_HIT_COLUMNS =
  "mrn, first_name, last_name, dob, age, gender, diagnosis, chief_complaint, room, facility_name, status";

export const hitName = (p: Pick<PatientHit, "first_name" | "last_name" | "mrn">) =>
  [p.first_name, p.last_name].filter(Boolean).join(" ") || p.mrn;

/* ---------------------------------------------------------------- dates of birth */

/** Part of a date of birth. At least a year, or a month and a day. */
export interface DobFragment {
  year?: number;
  /** One pair, or both readings of an ambiguous "03/04". */
  days?: Array<{ month: number; day: number }>;
  /** Month alone, only with a year. */
  month?: number;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH_RE =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const FIRST_YEAR = 1900;

const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function fragment(
  year: number | undefined,
  pairs: Array<[month: number, day: number]>,
): DobFragment | null {
  const days = pairs
    .filter(([m, d]) => m >= 1 && m <= 12 && d >= 1 && d <= daysIn(year ?? 2000, m))
    .filter(([m, d], i, all) => all.findIndex((x) => x[0] === m && x[1] === d) === i)
    .map(([month, day]) => ({ month, day }));
  return days.length ? { ...(year === undefined ? {} : { year }), days } : null;
}

/**
 * Takes a date of birth out of what was typed: "1951", "1951-12", "1951-12-15", "12/15/1951", "15 Dec 1951",
 * "Dec 1951", "15 Dec" or "12/15". `rest` is what is left to match as words; a bare year stays in it as well,
 * because four digits may be part of an MRN.
 */
export function takeDob(
  query: string,
  thisYear = new Date().getUTCFullYear(),
): { dob: DobFragment | null; rest: string; bareYear: boolean } {
  const year = (s: string | undefined) => {
    const n = Number(s);
    return s && n >= FIRST_YEAR && n <= thisYear ? n : undefined;
  };
  const patterns: Array<[RegExp, (m: RegExpExecArray) => DobFragment | null]> = [
    [
      /\b(\d{4})-(\d{1,2})-(\d{1,2})(?![\w-])/,
      (m) => (year(m[1]) ? fragment(year(m[1]), [[+m[2], +m[3]]]) : null),
    ],
    [
      /\b(\d{4})-(\d{2})-?(?![\w-])/,
      (m) => (year(m[1]) && +m[2] >= 1 && +m[2] <= 12 ? { year: year(m[1]), month: +m[2] } : null),
    ],
    // A month still being typed: "1951-" or "1951-1".
    [/\b(\d{4})-\d?$/, (m) => (year(m[1]) ? { year: year(m[1]) } : null)],
    [
      /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4})|\/\d{0,3}$)?(?![\w/])/,
      (m) =>
        m[3] && !year(m[3])
          ? null
          : fragment(year(m[3]), [
              [+m[1], +m[2]],
              [+m[2], +m[1]],
            ]),
    ],
    [
      new RegExp(`\\b(\\d{1,2})\\s+${MONTH_RE}\\b(?:\\s+(\\d{4})\\b)?`, "i"),
      (m) => (m[3] && !year(m[3]) ? null : fragment(year(m[3]), [[monthOf(m[2]), +m[1]]])),
    ],
    [
      new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})\\b(?:,?\\s+(\\d{4})\\b)?`, "i"),
      (m) => (m[3] && !year(m[3]) ? null : fragment(year(m[3]), [[monthOf(m[1]), +m[2]]])),
    ],
    [
      new RegExp(`\\b${MONTH_RE}\\s+(\\d{4})\\b`, "i"),
      (m) => (year(m[2]) ? { year: year(m[2]), month: monthOf(m[1]) } : null),
    ],
  ];
  for (const [re, read] of patterns) {
    const m = re.exec(query);
    const dob = m && read(m);
    if (dob) {
      return { dob, rest: query.replace(m[0], " ").replace(/\s+/g, " ").trim(), bareYear: false };
    }
  }
  const y = /\b(\d{4})(?![\w-])/.exec(query);
  if (y && year(y[1])) return { dob: { year: year(y[1]) }, rest: query.trim(), bareYear: true };
  return { dob: null, rest: query.trim(), bareYear: false };
}

export function dobMatches(dob: string | null | undefined, f: DobFragment): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob ?? "");
  if (!m) return false;
  const [year, month, day] = [+m[1], +m[2], +m[3]];
  if (f.year !== undefined && f.year !== year) return false;
  if (f.month !== undefined && f.month !== month) return false;
  return !f.days || f.days.some((d) => d.month === month && d.day === day);
}

/** The PostgREST condition for a fragment. The column is a date, so text matching is not available on it. */
export function dobFilter(f: DobFragment, thisYear = new Date().getUTCFullYear()): string {
  if (f.days) {
    const years =
      f.year !== undefined
        ? [f.year]
        : Array.from({ length: thisYear - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
    const dates = f.days.flatMap(({ month, day }) =>
      years.filter((y) => day <= daysIn(y, month)).map((y) => iso(y, month, day)),
    );
    return `dob.in.(${dates.join(",")})`;
  }
  const y = f.year!;
  const [from, to] = f.month
    ? [iso(y, f.month, 1), iso(y, f.month, daysIn(y, f.month))]
    : [iso(y, 1, 1), iso(y, 12, 31)];
  return `and(dob.gte.${from},dob.lte.${to})`;
}

/* ---------------------------------------------------------------- queries */

/**
 * The two bounded reads behind a patient search, each a list of `or` filters that must all hold, or null when there is
 * too little to search for. `identity` is name, MRN and date of birth; `clinical` also accepts the diagnosis or the
 * complaint. They are separate so that common words in diagnoses cannot push a named patient out of the limit.
 */
export function patientQueries(query: string): { identity: string[]; clinical: string[] } | null {
  const { dob, rest, bareYear } = takeDob(query);
  const words = patientSearchFilters(rest) ?? [];
  if (words.length === 0 && !dob) return null;
  const birth = dob ? dobFilter(dob) : null;
  // A bare year is one of the words: it may match the date of birth instead of the text.
  const alternative = (f: string) =>
    bareYear && birth && f.includes(`%${dob!.year}%`) ? `${f},${birth}` : f;
  const must = birth && !bareYear ? [birth] : [];
  return {
    identity: [...words.map(alternative), ...must],
    clinical: words.length
      ? [
          ...words
            .map((f) =>
              f.replace(
                /mrn\.ilike\.(%[^,]*%)/,
                "mrn.ilike.$1,diagnosis.ilike.$1,chief_complaint.ilike.$1",
              ),
            )
            .map(alternative),
          ...must,
        ]
      : [],
  };
}

/* ---------------------------------------------------------------- ranking */

const lower = (s: string | null | undefined) => (s ?? "").toLowerCase();
const wordStarts = (hay: string, needle: string) =>
  hay.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(needle));

/** How well one typed word fits one text: whole, start, start of a later word, anywhere, not at all. */
function fit(text: string, word: string): number {
  if (!text || !word) return 0;
  if (text === word) return 1;
  if (text.startsWith(word)) return 0.85;
  if (wordStarts(text, word)) return 0.75;
  return text.includes(word) ? 0.4 : 0;
}

export interface RankContext {
  facility?: string | null;
  recentMrns?: string[];
}

/**
 * 0 when the patient does not match. Identity outranks clinical text: an MRN, then a name, then a date of birth, then
 * a diagnosis, then the complaint. Every word must match somewhere.
 */
export function scorePatient(p: PatientHit, query: string, ctx: RankContext = {}): number {
  const { dob, rest, bareYear } = takeDob(query);
  const words = lower(rest)
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 && !dob) return 0;
  const mrn = lower(p.mrn);
  const mrnDigits = mrn.replace(/\D/g, "");
  const scores: number[] = [];
  if (dob && !bareYear) {
    if (!dobMatches(p.dob, dob)) return 0;
    scores.push(dob.year !== undefined && dob.days ? 80 : 65);
  }
  for (const w of words) {
    const best = Math.max(
      w === mrn || (w.length >= 4 && w === mrnDigits) ? 120 : 0,
      /\d/.test(w) && (mrn.startsWith(w) || mrnDigits.startsWith(w)) ? 90 : 0,
      /\d|^mrn/.test(w) && mrn.includes(w) ? 60 : 0,
      100 * fit(lower(p.last_name), w),
      95 * fit(lower(p.first_name), w),
      bareYear && w === String(dob!.year) && dobMatches(p.dob, dob!) ? 65 : 0,
      40 * fit(lower(p.diagnosis), w),
      25 * fit(lower(p.chief_complaint), w),
    );
    if (best === 0) return 0;
    scores.push(best);
  }
  const base = scores.reduce((a, b) => a + b, 0) / scores.length;
  return (
    base +
    (p.status === "Admitted" ? 4 : 0) +
    (ctx.facility && p.facility_name === ctx.facility ? 2 : 0) +
    (ctx.recentMrns?.includes(p.mrn) ? 1 : 0)
  );
}

export function rankPatients(
  hits: PatientHit[],
  query: string,
  ctx: RankContext = {},
  limit = 8,
): PatientHit[] {
  const byMrn = new Map(hits.map((h) => [h.mrn, h]));
  return [...byMrn.values()]
    .map((p) => ({ p, score: scorePatient(p, query, ctx) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || hitName(a.p).localeCompare(hitName(b.p)))
    .slice(0, limit)
    .map((x) => x.p);
}

/** 0 when a label or its keywords do not contain every typed word. */
export function scoreLabel(label: string, keywords: string | undefined, query: string): number {
  const words = lower(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const l = lower(label);
  if (l.startsWith(words.join(" "))) return 100;
  let total = 0;
  for (const w of words) {
    const best = Math.max(90 * fit(l, w), 50 * fit(lower(keywords), w));
    if (best === 0) return 0;
    total += best;
  }
  return total / words.length;
}

/** Pages for a query, best first; the signed-in role's own pages win a tie. */
export function rankModules(modules: NavModule[], query: string, own: string[]): NavModule[] {
  return modules
    .map((m) => ({ m, score: scoreLabel(m.label, m.keywords, query) }))
    .filter((x) => x.score > 0)
    .map((x) => ({ ...x, score: x.score + (own.includes(x.m.id) ? 5 : 0) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.m);
}

/**
 * Whether pages are listed above patients. Decided from the typed text alone, so results that arrive later never move
 * the row that Enter will open.
 */
export const pagesFirst = (modules: NavModule[], query: string) =>
  query.trim().length >= 3 && modules.some((m) => scoreLabel(m.label, undefined, query) >= 60);
