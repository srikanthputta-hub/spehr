/**
 * Operations uses (docs/use-catalogue/wave3.md, step 2): the four value_set_uses kinds that drive operations behaviour
 * from a patient's codes instead of fixed text.
 *
 *   follow_up_rule         "Discharge Follow-Up"        a diagnosis in the set books the post-discharge recall visit
 *                                                       with the rule's specialty within its window (structural gap 5)
 *   discharge_instruction  "Discharge Instructions"     a diagnosis (or, for an RxNorm set, a medication order) adds an
 *                                                       instruction block to Patient Education & Counseling
 *   nursing_task           "Nursing Board Tasks"        a diagnosis puts a task in the nursing board's Tasks column
 *   board_alert            "Nursing Board Alert Pill"   a diagnosis shows the board's pill instead of the
 *                                                       chief-complaint keyword match (structural gap 7)
 *
 * A patient's diagnoses are their ACTIVE conditions (any category) plus the admission codes on patients.snomed_codes
 * (structural gap 2). Medication orders count unless rejected, cancelled or stopped, matched on rxnorm_code and
 * ingredient_rxcui. A set is looked up by name: bound to the rule's consumer (value_set_dependencies), else the
 * published library; a rule whose set is not published is silent.
 *
 * Fallbacks: no rule (table missing, no rows, nothing matches) leaves each consumer exactly as it was: the recall coin
 * flip and the PCP at the default interval, the generic counselling lines, an empty Tasks cell, the keyword pill.
 *
 * Pure evaluators plus loaders that read through a structural client and never throw. Imports from Deno and Vite.
 */
import {
  boardAlertRules,
  dischargeInstructionRules,
  followUpRules,
  nursingTaskRules,
  readValueSetUses,
  resolveUses,
  type BoardAlertConfig,
  type BoardAlertSeverity,
  type CareGapSeverity,
  type DischargeInstructionConfig,
  type FollowUpRuleConfig,
  type InstructionAudience,
  type NursingTaskConfig,
  type SetRule,
  type UsesSnapshot,
} from "./value-set-uses.ts";
import {
  extensionalContains,
  isInactiveOrderStatus,
  setDisplayFor,
} from "./safety-alerts-matching.ts";

export const FOLLOW_UP_CONSUMER = "Discharge Follow-Up";
export const DISCHARGE_INSTRUCTIONS_CONSUMER = "Discharge Instructions";
export const NURSING_TASKS_CONSUMER = "Nursing Board Tasks";
export const BOARD_ALERT_CONSUMER = "Nursing Board Alert Pill";

/** A published set as these evaluators need it. */
export type OpsSet = {
  name: string;
  vocabulary?: string | null;
  codes: Array<{ code: string; display?: string }> | null;
};
export type SetLookup = (name: string) => OpsSet | undefined;

const str = (v: unknown) => String(v ?? "").trim();
const SEVERITY_RANK: Record<CareGapSeverity, number> = { HIGH: 0, MODERATE: 1, INFO: 2 };

/** The first code of `codes` (in order) that is in `set`, or null. Pure. */
function firstHit(set: OpsSet | undefined, codes: Iterable<string>): string | null {
  if (!set) return null;
  for (const c of codes) if (c && extensionalContains(set, c)) return c;
  return null;
}

/** An RxNorm set is matched on medication orders; every other set on diagnoses. Pure. */
export function isMedicationSet(set: OpsSet | undefined): boolean {
  return str(set?.vocabulary).toLowerCase() === "rxnorm";
}

/* ------------------------------------------------------------------ */
/*  follow_up_rule                                                     */
/* ------------------------------------------------------------------ */

export type FollowUpMatch = {
  ruleKey: string;
  label: string;
  specialty: string;
  withinDays: number;
  severity: CareGapSeverity;
  setName: string;
  /** The diagnosis that matched, and its display (from the set when the caller has none). */
  code: string;
  display: string;
};

/**
 * The follow-up rule that applies to a patient with these diagnosis codes, or null: the shortest window wins, then the
 * higher severity, then row order. Pure.
 */
export function pickFollowUpRule(
  rules: SetRule<FollowUpRuleConfig>[],
  sets: SetLookup,
  diagnosisCodes: Iterable<string>,
): FollowUpMatch | null {
  const codes = [...diagnosisCodes];
  let best: FollowUpMatch | null = null;
  for (const r of rules) {
    const set = sets(r.setName);
    const code = firstHit(set, codes);
    if (!code) continue;
    const c = r.config;
    const m: FollowUpMatch = {
      ruleKey: c.rule_key,
      label: c.label,
      specialty: c.specialty,
      withinDays: c.within_days,
      severity: c.severity,
      setName: r.setName,
      code,
      display: setDisplayFor(set, code) ?? code,
    };
    if (
      !best ||
      m.withinDays < best.withinDays ||
      (m.withinDays === best.withinDays && SEVERITY_RANK[m.severity] < SEVERITY_RANK[best.severity])
    )
      best = m;
  }
  return best;
}

/**
 * The follow-up interval in days. No rule: the clinician's stated interval, else `fallbackDays` (unchanged
 * behaviour). A rule: its window, or the clinician's stated interval when that is sooner. Pure.
 */
export function followUpDaysFor(
  match: FollowUpMatch | null,
  clinicianDays: number | null | undefined,
  fallbackDays: number,
): number {
  const stated = typeof clinicianDays === "number" && clinicianDays > 0 ? clinicianDays : null;
  if (!match) return stated ?? fallbackDays;
  return stated !== null ? Math.min(stated, match.withinDays) : match.withinDays;
}

/** The recall appointment's practitioner text and description for a rule. Pure. */
export function followUpAppointmentText(
  match: FollowUpMatch,
  primaryCarePhysician: string | null | undefined,
  days: number,
): { practitioner: string | null; description: string } {
  const pcp = str(primaryCarePhysician);
  const primary = /^primary care|^pcp$/i.test(match.specialty.trim());
  return {
    practitioner: primary ? pcp || null : `${match.specialty} clinic`,
    description:
      `Post-discharge ${match.specialty} follow-up within ${days} days: ${match.label}`.slice(
        0,
        300,
      ),
  };
}

export type RecallDecision =
  | { schedule: false; reason: "disabled" | "coin_flip" | "recall_admission" | "no_facility" }
  | {
      schedule: true;
      /** "rule": a follow_up_rule matched (no coin flip); "default": the coin flip came up. */
      source: "rule" | "default";
      days: number;
      practitioner: string | null;
      description: string;
    };

/**
 * Whether a discharge books a recall visit, and with whom. Without a rule this is the old logic unchanged: recall
 * enabled, a `recall_rate` coin flip (`roll` in [0, 1)), not itself a recall admission, a facility; the PCP; the
 * chief complaint in the description. With a matching rule the coin flip is skipped (every such patient is booked)
 * and the rule's specialty and label are used; the other checks stay. Pure.
 */
export function decideRecall(args: {
  recallEnabled: boolean;
  recallRate: number;
  roll: number;
  admissionSource: string | null | undefined;
  facility: string | null | undefined;
  followUp: FollowUpMatch | null;
  days: number;
  primaryCarePhysician: string | null | undefined;
  chiefComplaint: string | null | undefined;
}): RecallDecision {
  if (!args.recallEnabled) return { schedule: false, reason: "disabled" };
  if (!args.followUp && !(args.roll < args.recallRate))
    return { schedule: false, reason: "coin_flip" };
  // Chain-breaker: a patient admitted BECAUSE of a recall does not get another one.
  if (args.admissionSource === "recall") return { schedule: false, reason: "recall_admission" };
  if (!args.facility) return { schedule: false, reason: "no_facility" };
  if (args.followUp) {
    const t = followUpAppointmentText(args.followUp, args.primaryCarePhysician, args.days);
    return { schedule: true, source: "rule", days: args.days, ...t };
  }
  return {
    schedule: true,
    source: "default",
    days: args.days,
    practitioner: args.primaryCarePhysician ?? null,
    description: `Post-discharge follow-up for ${args.chiefComplaint ?? "recent admission"}`,
  };
}

/* ------------------------------------------------------------------ */
/*  discharge_instruction                                              */
/* ------------------------------------------------------------------ */

export type DischargeInstructionMatch = {
  key: string;
  title: string;
  text: string;
  audience: InstructionAudience;
  setName: string;
};

/**
 * The instruction blocks for a patient, in display order, one per instruction_key: an RxNorm set matches a
 * medication code, any other set a diagnosis code. Pure.
 */
export function matchDischargeInstructions(
  rules: SetRule<DischargeInstructionConfig>[],
  sets: SetLookup,
  patient: { diagnosisCodes: Iterable<string>; medicationCodes: Iterable<string> },
): DischargeInstructionMatch[] {
  const dx = [...patient.diagnosisCodes];
  const meds = [...patient.medicationCodes];
  const out: DischargeInstructionMatch[] = [];
  for (const r of rules) {
    if (out.some((m) => m.key === r.config.instruction_key)) continue;
    const set = sets(r.setName);
    if (!firstHit(set, isMedicationSet(set) ? meds : dx)) continue;
    out.push({
      key: r.config.instruction_key,
      title: r.config.title,
      text: r.config.text,
      audience: r.config.audience,
      setName: r.setName,
    });
  }
  return out;
}

/** The medication codes that count for instructions: rxnorm_code and ingredient_rxcui of every active order. Pure. */
export function activeMedicationCodes(rows: unknown): string[] {
  const out: string[] = [];
  for (const r of Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []) {
    if (!r || isInactiveOrderStatus(r.status as string | null)) continue;
    for (const c of [str(r.rxnorm_code), str(r.ingredient_rxcui)])
      if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  nursing_task, board_alert                                          */
/* ------------------------------------------------------------------ */

export type NursingTaskMatch = { key: string; label: string; dueHint: string; setName: string };

/** The board tasks for one patient, in display order, one per task_key. Pure. */
export function matchNursingTasks(
  rules: SetRule<NursingTaskConfig>[],
  sets: SetLookup,
  diagnosisCodes: Iterable<string>,
): NursingTaskMatch[] {
  const codes = [...diagnosisCodes];
  const out: NursingTaskMatch[] = [];
  for (const r of rules) {
    if (out.some((t) => t.key === r.config.task_key)) continue;
    if (!firstHit(sets(r.setName), codes)) continue;
    out.push({
      key: r.config.task_key,
      label: r.config.label,
      dueHint: r.config.due_hint,
      setName: r.setName,
    });
  }
  return out;
}

/** The Tasks cell text: the labels joined, or "—" when there are none. Pure. */
export function nursingTaskCell(tasks: NursingTaskMatch[] | null | undefined): string {
  return tasks && tasks.length > 0 ? tasks.map((t) => t.label).join(" · ") : "—";
}

export type BoardAlertMatch = {
  key: string;
  label: string;
  severity: BoardAlertSeverity;
  setName: string;
  code: string;
};

/** Every board pill for one patient, one per pill_key: critical first, then `order`. Pure. */
export function matchBoardAlerts(
  rules: SetRule<BoardAlertConfig>[],
  sets: SetLookup,
  diagnosisCodes: Iterable<string>,
): BoardAlertMatch[] {
  const codes = [...diagnosisCodes];
  const out: BoardAlertMatch[] = [];
  for (const r of rules) {
    if (out.some((a) => a.key === r.config.pill_key)) continue;
    const code = firstHit(sets(r.setName), codes);
    if (code)
      out.push({
        key: r.config.pill_key,
        label: r.config.label,
        severity: r.config.severity,
        setName: r.setName,
        code,
      });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Loading                                                            */
/* ------------------------------------------------------------------ */

/** The part of a Supabase client the loaders need. */
export type OpsClient = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (table: string) => any;
};

type AnyRow = Record<string, unknown>;
const rowsOf = (res: unknown): AnyRow[] => {
  const d = (res as { data?: unknown } | null)?.data;
  return Array.isArray(d) ? (d as AnyRow[]) : [];
};
/** Told about a read that failed, for a caller that must show it; the loaders themselves never throw. */
export type OnReadError = (message: string) => void;
/** Reports a read that threw (null) or came back with an error. */
const checkRead = (res: unknown, what: string, onError?: OnReadError) => {
  const error = (res as { error?: { message?: string } | null } | null)?.error;
  if (res == null || error) onError?.(`${what}: ${error?.message ?? "the read failed"}`);
};
const asSet = (r: AnyRow | null | undefined): OpsSet | null =>
  r && str(r.name)
    ? {
        name: str(r.name),
        vocabulary: (r.vocabulary as string | null) ?? null,
        codes: Array.isArray(r.codes) ? (r.codes as OpsSet["codes"]) : [],
      }
    : null;

/**
 * A lookup for the sets `names`: bound to `consumer` (by dependency name, published), else the published library set
 * of that name. A failed read contributes nothing; never throws.
 */
export async function loadSetLookup(
  client: OpsClient,
  consumer: string,
  names: string[],
  onError?: OnReadError,
): Promise<SetLookup> {
  const wanted = [...new Set(names.map(str).filter(Boolean))];
  if (wanted.length === 0) return () => undefined;
  const bound = new Map<string, OpsSet>();
  const lib = new Map<string, OpsSet>();
  try {
    const [deps, pub] = await Promise.all([
      Promise.resolve()
        .then(() =>
          client
            .from("value_set_dependencies")
            .select(
              "value_set_name, custom_value_sets:value_set_id ( name, vocabulary, codes, status )",
            )
            .eq("consumer", consumer),
        )
        .catch(() => null),
      Promise.resolve()
        .then(() =>
          client
            .from("custom_value_sets")
            .select("name, vocabulary, codes")
            .eq("status", "published")
            .in("name", wanted),
        )
        .catch(() => null),
    ]);
    checkRead(deps, "Value set bindings", onError);
    checkRead(pub, "Value sets", onError);
    for (const d of rowsOf(deps)) {
      const j = d.custom_value_sets;
      const row = (Array.isArray(j) ? j[0] : j) as AnyRow | null | undefined;
      if (!row || (row.status && row.status !== "published")) continue;
      const set = asSet(row);
      const name = str(d.value_set_name);
      if (set && name && !bound.has(name)) bound.set(name, set);
    }
    for (const r of rowsOf(pub)) {
      const set = asSet(r);
      if (set && !lib.has(set.name)) lib.set(set.name, set);
    }
  } catch {
    // nothing resolves: every rule stays silent
  }
  return (name) => bound.get(str(name)) ?? lib.get(str(name));
}

/**
 * Per MRN: active condition codes plus the patient row's snomed_codes. `patients`: rows the caller already has
 * ({mrn, snomed_codes}). A failed read contributes nothing; never throws.
 */
export async function loadActiveDiagnosisCodes(
  client: OpsClient,
  patients: Array<{ mrn?: unknown; snomed_codes?: unknown }>,
  onError?: OnReadError,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const into = (mrn: string) => {
    let s = out.get(mrn);
    if (!s) out.set(mrn, (s = new Set()));
    return s;
  };
  const mrns = [...new Set(patients.map((p) => str(p.mrn)).filter(Boolean))];
  if (mrns.length === 0) return out;
  try {
    const res = await Promise.resolve()
      .then(() =>
        client
          .from("conditions")
          .select("mrn, snomed_code, clinical_status")
          .in("mrn", mrns)
          .eq("clinical_status", "active"),
      )
      .catch(() => null);
    checkRead(res, "Coded diagnoses", onError);
    for (const r of rowsOf(res)) {
      const mrn = str(r.mrn);
      const c = str(r.snomed_code);
      if (mrn && c) into(mrn).add(c);
    }
  } catch {
    // conditions contribute nothing
  }
  for (const p of patients) {
    const mrn = str(p.mrn);
    if (!mrn) continue;
    const codes = Array.isArray(p.snomed_codes) ? p.snomed_codes : [];
    for (const raw of codes) {
      const c = str(raw);
      if (c) into(mrn).add(c);
    }
  }
  return out;
}

export type DischargeExtras = {
  followUp: FollowUpMatch | null;
  instructions: DischargeInstructionMatch[];
};
export const NO_DISCHARGE_EXTRAS: DischargeExtras = { followUp: null, instructions: [] };

/**
 * The follow-up rule and instruction blocks for one discharge. Reads value_set_uses (or `snapshot`), then, only when
 * there are rules, the sets they name and the patient's active conditions. Never throws; NO_DISCHARGE_EXTRAS on any
 * failure (the narrative and the recall then behave as before).
 */
export async function loadDischargeExtras(
  client: OpsClient,
  args: {
    mrn: string;
    patient: { snomed_codes?: unknown } | null;
    /** medication_orders rows (rxnorm_code, ingredient_rxcui, status); read for `mrn` when absent. */
    meds?: unknown[];
    snapshot?: UsesSnapshot | null;
  },
): Promise<DischargeExtras> {
  try {
    if (!args.mrn) return NO_DISCHARGE_EXTRAS;
    const snap = args.snapshot === undefined ? await readValueSetUses(client) : args.snapshot;
    const fu = followUpRules(resolveUses(snap, "follow_up_rule", FOLLOW_UP_CONSUMER, []));
    const di = dischargeInstructionRules(
      resolveUses(snap, "discharge_instruction", DISCHARGE_INSTRUCTIONS_CONSUMER, []),
    );
    if (fu.length === 0 && di.length === 0) return NO_DISCHARGE_EXTRAS;
    const [fuSets, diSets, codesByMrn] = await Promise.all([
      loadSetLookup(
        client,
        FOLLOW_UP_CONSUMER,
        fu.map((r) => r.setName),
      ),
      loadSetLookup(
        client,
        DISCHARGE_INSTRUCTIONS_CONSUMER,
        di.map((r) => r.setName),
      ),
      loadActiveDiagnosisCodes(client, [
        { mrn: args.mrn, snomed_codes: args.patient?.snomed_codes },
      ]),
    ]);
    const dx = codesByMrn.get(args.mrn) ?? new Set<string>();
    let meds: unknown[] = args.meds ?? [];
    if (!args.meds && di.length > 0) {
      const res = await Promise.resolve()
        .then(() =>
          client
            .from("medication_orders")
            .select("rxnorm_code, ingredient_rxcui, status")
            .eq("patient_mrn", args.mrn),
        )
        .catch(() => null);
      meds = rowsOf(res);
    }
    return {
      followUp: pickFollowUpRule(fu, fuSets, dx),
      instructions: matchDischargeInstructions(di, diSets, {
        diagnosisCodes: dx,
        medicationCodes: activeMedicationCodes(meds),
      }),
    };
  } catch (e) {
    console.warn("[operations-uses] discharge extras failed", (e as Error)?.message ?? e);
    return NO_DISCHARGE_EXTRAS;
  }
}

export type BoardExtras = { tasks: NursingTaskMatch[]; alerts: BoardAlertMatch[] };

/**
 * Tasks and coded pills per MRN for the clinical boards. Reads value_set_uses (or `snapshot`), then, only when there are
 * rules, the sets and the patients' active conditions (`patients` carry mrn and snomed_codes). An MRN with nothing is
 * absent. Never throws: a missing alert rule looks the same as no alert, so pass `onError` and show what it says.
 */
export async function loadBoardExtras(
  client: OpsClient,
  patients: Array<{ mrn?: unknown; snomed_codes?: unknown }>,
  snapshot?: UsesSnapshot | null,
  onError?: OnReadError,
): Promise<Map<string, BoardExtras>> {
  const out = new Map<string, BoardExtras>();
  try {
    if (patients.length === 0) return out;
    const snap = snapshot === undefined ? await readValueSetUses(client) : snapshot;
    if (snap?.source !== "table") onError?.(`Alert rules: ${snap?.error ?? "not loaded"}`);
    const tasks = nursingTaskRules(resolveUses(snap, "nursing_task", NURSING_TASKS_CONSUMER, []));
    const alerts = boardAlertRules(resolveUses(snap, "board_alert", BOARD_ALERT_CONSUMER, []));
    if (tasks.length === 0 && alerts.length === 0) return out;
    const [taskSets, alertSets, codesByMrn] = await Promise.all([
      loadSetLookup(
        client,
        NURSING_TASKS_CONSUMER,
        tasks.map((r) => r.setName),
        onError,
      ),
      loadSetLookup(
        client,
        BOARD_ALERT_CONSUMER,
        alerts.map((r) => r.setName),
        onError,
      ),
      loadActiveDiagnosisCodes(client, patients, onError),
    ]);
    for (const [mrn, codes] of codesByMrn) {
      const t = matchNursingTasks(tasks, taskSets, codes);
      const a = matchBoardAlerts(alerts, alertSets, codes);
      if (t.length > 0 || a.length > 0) out.set(mrn, { tasks: t, alerts: a });
    }
  } catch (e) {
    console.warn("[operations-uses] board extras failed", (e as Error)?.message ?? e);
    onError?.(`Alert rules: ${(e as Error)?.message ?? "the read failed"}`);
  }
  return out;
}
