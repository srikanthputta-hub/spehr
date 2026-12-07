/**
 * Scoring helpers for the Auto Terminologist evaluation suite. Pure, no I/O.
 */

/** Precision and recall of a built code list against a reference (golden) list. Codes compared as trimmed strings. */
export function scoreCodes(
  built: Iterable<string>,
  reference: Iterable<string>,
): { precision: number; recall: number; missing: string[]; extra: string[]; shared: number } {
  const b = new Set([...built].map((c) => String(c).trim()).filter(Boolean));
  const r = new Set([...reference].map((c) => String(c).trim()).filter(Boolean));
  const shared = [...b].filter((c) => r.has(c));
  return {
    precision: b.size === 0 ? (r.size === 0 ? 1 : 0) : shared.length / b.size,
    recall: r.size === 0 ? 1 : shared.length / r.size,
    missing: [...r].filter((c) => !b.has(c)),
    extra: [...b].filter((c) => !r.has(c)),
    shared: shared.length,
  };
}

/** A ratio as a percentage string, "n/a" when there is nothing to divide. */
export function pct(n: number, d: number): string {
  return d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`;
}

export type CaseResult = {
  suite: string;
  id: string;
  ok: boolean;
  /** A documented limitation: reported, but does not fail the gate. */
  knownGap?: boolean;
  /** An incident turned into a permanent case. */
  regression?: boolean;
  expected: string;
  actual: string;
};

/** One row per suite: how many cases passed, how many are known gaps, how many are regressions. */
export function summarise(results: CaseResult[]): Array<{
  suite: string;
  total: number;
  passed: number;
  failed: number;
  knownGaps: number;
  regressions: number;
  regressionsPassed: number;
}> {
  const by = new Map<string, CaseResult[]>();
  for (const r of results) by.set(r.suite, [...(by.get(r.suite) ?? []), r]);
  return [...by.entries()].map(([suite, rs]) => {
    const gaps = rs.filter((r) => r.knownGap);
    const counted = rs.filter((r) => !r.knownGap);
    const regs = counted.filter((r) => r.regression);
    return {
      suite,
      total: counted.length,
      passed: counted.filter((r) => r.ok).length,
      failed: counted.filter((r) => !r.ok).length,
      knownGaps: gaps.length,
      regressions: regs.length,
      regressionsPassed: regs.filter((r) => r.ok).length,
    };
  });
}

/** The scorecard as aligned plain text. */
export function formatScorecard(results: CaseResult[]): string {
  const rows = summarise(results);
  const head = ["Suite", "Cases", "Passed", "Accuracy", "Regressions", "Known gaps"];
  const body = rows.map((r) => [
    r.suite,
    String(r.total),
    String(r.passed),
    pct(r.passed, r.total),
    `${r.regressionsPassed}/${r.regressions}`,
    String(r.knownGaps),
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ");
  const failures = results
    .filter((r) => !r.ok && !r.knownGap)
    .map((r) => `  FAIL ${r.suite} / ${r.id}: expected ${r.expected}, got ${r.actual}`);
  const gaps = results
    .filter((r) => r.knownGap)
    .map((r) => `  gap  ${r.suite} / ${r.id}: expected ${r.expected}, got ${r.actual}`);
  return [
    "",
    "Auto Terminologist evaluation scorecard",
    line(head),
    line(widths.map((w) => "-".repeat(w))),
    ...body.map(line),
    ...(failures.length ? ["", "Failures:", ...failures] : []),
    ...(gaps.length ? ["", "Known gaps (reported, not gating):", ...gaps] : []),
    "",
  ].join("\n");
}
