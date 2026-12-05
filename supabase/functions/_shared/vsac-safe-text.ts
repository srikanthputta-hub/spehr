/**
 * VSAC-safe text: never put a character the VSAC Authoring Tool rejects into a packet field.
 *
 * VSAC's Purpose fields must be English-only, and a value set NAME is stricter still (it refused
 * "High-Acuity ED Presentations"). Anything the engine composes that a person or browser agent
 * will TYPE into VSAC (the packet title and the four purpose fields) goes through `vsacSafeText`
 * first; `isVsacSafe` / `findVsacUnsafeChar` are the matching check used by verification.
 *
 * Pure and dependency-free (no Supabase, no framework import) so it is safe to import from both the
 * Vite frontend and a Deno edge function, exactly like `safety-alerts-matching.ts`. The table
 * lives HERE ONLY; do not copy it.
 *
 * What is deliberately NOT touched: ASCII punctuation such as ' " & / ( ) , ; : % + = < > and the
 * ordinary hyphen. Those are printable ASCII, so the English-only rule does not reject them, and
 * clinical text needs them ("Type 2 diabetes mellitus", "(e.g., x)", "A/B"). The one exception is
 * `vsacSafeName`, for the value set NAME only: VSAC rejects `+ * ? : - | ! " ; %` in a name.
 */

/** Separators that sit between two words (middle dot, bullets, interpunct look-alikes). */
const SEPARATORS = "·•∙⋅‧●▪◦・";

/** One-for-one replacements, applied before accent stripping. Keys are single characters. */
const REPLACEMENTS: Record<string, string> = {
  // dashes and hyphens
  "‐": "-", // hyphen
  "‑": "-", // non-breaking hyphen
  "‒": "-", // figure dash
  "–": "-", // en dash
  "—": "-", // em dash
  "―": "-", // horizontal bar
  "−": "-", // minus sign
  // curly / angled quotes
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'", // prime
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
  "″": '"', // double prime
  "«": '"',
  "»": '"',
  // symbols
  "…": "...", // ellipsis
  "≥": ">=",
  "≤": "<=",
  "≠": "!=",
  "≈": "~",
  "±": "+/-",
  "×": "x",
  "°": " degrees",
  µ: "u", // micro sign
  μ: "u", // Greek small mu
  "→": "->",
  "←": "<-",
  "½": "1/2",
  "¼": "1/4",
  "¾": "3/4",
  "™": "(TM)",
  "®": "(R)",
  "©": "(C)",
  // letters NFD does not decompose
  ß: "ss",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
  ø: "o",
  Ø: "O",
  ł: "l",
  Ł: "L",
  đ: "d",
  Đ: "D",
  // spaces: non-breaking and the Unicode space family
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  " ": " ",
  "　": " ",
  " ": " ",
  " ": " ",
  // invisible characters: removed
  "­": "", // soft hyphen
  "​": "",
  "‌": "",
  "‍": "",
  "⁠": "",
  "﻿": "",
};

// The character classes are built from the tables above; the zero-width joiner in REPLACEMENTS is
// listed on purpose (it is removed), not used as part of a joined sequence.
/* eslint-disable no-misleading-character-class */
const REPLACE_RE = new RegExp(`[${Object.keys(REPLACEMENTS).join("")}]`, "g");
const SEP_BETWEEN_RE = new RegExp(`\\s*[${SEPARATORS}]+\\s*`, "g");
const SEP_EDGE_RE = new RegExp(`^[\\s${SEPARATORS}]+|[\\s${SEPARATORS}]+$`, "g");
/* eslint-enable no-misleading-character-class */
const NON_PRINTABLE_ASCII_RE = /[^\x20-\x7E]/g;

/**
 * Collapse NESTED double quotes: `"A "B""` -> `"A B"`. A quote opens a span when it follows the
 * start, whitespace or an opening bracket and is followed by a non-space; every other quote closes
 * one. Inside an open span, an inner opener and its closer are dropped. Unbalanced quotes are kept.
 */
function collapseNestedQuotes(text: string): string {
  let depth = 0;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '"') {
      out += ch;
      continue;
    }
    const prev = i === 0 ? "" : text[i - 1];
    const next = i + 1 < text.length ? text[i + 1] : "";
    const opens = (prev === "" || /[\s([]/.test(prev)) && next !== "" && !/\s/.test(next);
    if (opens) {
      depth += 1;
      if (depth === 1) out += ch; // the outermost opener stays; inner ones are dropped
    } else if (depth > 0) {
      if (depth === 1) out += ch;
      depth -= 1;
    } else {
      out += ch; // a stray closing quote with nothing open: leave it
    }
  }
  return out;
}

function sanitiseOnce(input: string): string {
  let t = input
    // a separator BETWEEN words becomes ", "; at either end of the text it is simply dropped
    .replace(SEP_EDGE_RE, "")
    .replace(SEP_BETWEEN_RE, ", ")
    .replace(/\u00B0(?=[A-Za-z])/g, " degrees ") // 38\u00B0C -> "38 degrees C"
    .replace(REPLACE_RE, (c) => REPLACEMENTS[c] ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // combining marks: accents become the bare letter
    .replace(/[\t\r\n\f\v]+/g, " ")
    .replace(NON_PRINTABLE_ASCII_RE, ""); // anything left that is not printable ASCII is dropped
  t = collapseNestedQuotes(t);
  return t
    .replace(/,(\s*,)+/g, ",")
    .replace(/ {2,}/g, " ")
    .trim();
}

/**
 * Printable ASCII only (0x20-0x7E), single-spaced and trimmed, with nested double quotes collapsed.
 * Idempotent: `vsacSafeText(vsacSafeText(x)) === vsacSafeText(x)`.
 */
export function vsacSafeText(s: string): string {
  let cur = typeof s === "string" ? s : s == null ? "" : String(s);
  // Run to a fixed point: removing a character can expose another pattern, and this guarantees
  // idempotence however odd the input is.
  for (let i = 0; i < 5; i++) {
    const next = sanitiseOnce(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/**
 * The characters VSAC's Authoring Tool rejects in a value set NAME: `+ * ? : - | ! " ; %`. (The Clinical
 * Focus, Data Element Scope, Inclusion and Exclusion fields reject only non-English characters, so a plain
 * hyphen or a colon is fine THERE; "High-Acuity ED Presentations" was refused as a name.) Parentheses,
 * commas, apostrophes, ampersands, slashes, letters, digits and other printable ASCII are accepted.
 */
export const VSAC_NAME_REJECTED_CHARS = '+*?:-|!";%';
const NAME_REJECTED_RE = /[+*?:\-|!";%]/g;

/**
 * Like `vsacSafeText`, for a value set NAME: each of VSAC_NAME_REJECTED_CHARS becomes a space, then spaces
 * are collapsed and the ends trimmed ("High-Acuity ED: Chest pain" -> "High Acuity ED Chest pain"). The
 * stored title is never changed; this is applied where the name is shown for typing into VSAC.
 */
export function vsacSafeName(s: string): string {
  return vsacSafeText(vsacSafeText(s).replace(NAME_REJECTED_RE, " "));
}

/** The first character VSAC would reject (not printable ASCII; line breaks and tabs are allowed). */
export function findVsacUnsafeChar(s: string): { char: string; index: number } | null {
  const text = typeof s === "string" ? s : "";
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i) as number;
    const ok = (cp >= 0x20 && cp <= 0x7e) || cp === 0x09 || cp === 0x0a || cp === 0x0d;
    const char = String.fromCodePoint(cp);
    if (!ok) return { char, index: i };
    i += char.length;
  }
  return null;
}

/** True when every character is one VSAC accepts (printable ASCII, plus tab and line breaks). */
export function isVsacSafe(s: string): boolean {
  return findVsacUnsafeChar(s) === null;
}

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  clinical_focus: "Clinical focus",
  data_element_scope: "Data element scope",
  inclusion_criteria: "Inclusion criteria",
  exclusion_criteria: "Exclusion criteria",
};

/**
 * Human-readable failures for the packet's title and four purpose fields (empty when all are safe),
 * e.g. "Clinical focus contains a character VSAC rejects: '·' (U+00B7) at position 187."
 * Position is 1-based, counted in characters of the trimmed text.
 */
export function describeVsacUnsafeText(packet: { title?: unknown; purpose?: unknown }): string[] {
  const out: string[] = [];
  const check = (key: string, value: unknown) => {
    const text = typeof value === "string" ? value.trim() : "";
    const bad = findVsacUnsafeChar(text);
    if (!bad) return;
    const hex = (bad.char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0");
    const position = [...text.slice(0, bad.index)].length + 1;
    out.push(
      `${FIELD_LABELS[key]} contains a character VSAC rejects: '${bad.char}' (U+${hex}) at position ${position}.`,
    );
  };
  check("title", packet.title);
  const purpose =
    packet.purpose && typeof packet.purpose === "object" && !Array.isArray(packet.purpose)
      ? (packet.purpose as Record<string, unknown>)
      : {};
  for (const key of [
    "clinical_focus",
    "data_element_scope",
    "inclusion_criteria",
    "exclusion_criteria",
  ])
    check(key, purpose[key]);
  return out;
}

/**
 * The `title` / `purpose` fields of a packet row rewritten VSAC-safe, containing ONLY what changes
 * (an empty object when the stored text is already safe). Used to repair a stored draft in a patch.
 */
export function vsacSafeTextPatch(row: { title?: unknown; purpose?: unknown }): {
  title?: string;
  purpose?: Record<string, unknown>;
} {
  const patch: { title?: string; purpose?: Record<string, unknown> } = {};
  if (typeof row.title === "string" && vsacSafeText(row.title) !== row.title.trim()) {
    const fixed = vsacSafeText(row.title);
    if (fixed) patch.title = fixed;
  }
  if (row.purpose && typeof row.purpose === "object" && !Array.isArray(row.purpose)) {
    const purpose = row.purpose as Record<string, unknown>;
    let changed = false;
    const next: Record<string, unknown> = { ...purpose };
    for (const [k, v] of Object.entries(purpose)) {
      if (typeof v === "string" && vsacSafeText(v) !== v.trim()) {
        next[k] = vsacSafeText(v);
        changed = true;
      }
    }
    if (changed) patch.purpose = next;
  }
  return patch;
}
