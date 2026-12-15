// Auto Terminologist Cycle — server-side, browser-independent trigger for
// the Auto Terminologist 10-minute background cycle.
//
// Why this exists:
//   The cycle (demand-queue processing, VSAC publication polling,
//   Drug-Allergy pair auto-linking, the proactive sweep, value-set
//   staleness flagging) used to run ONLY from
//   `src/hooks/useAutoTerminologist.ts`, a client-side React
//   `setInterval` — so it went completely silent for ~28.7h (confirmed
//   via `auto_terminologist_log`'s heartbeat gap: 2026-11-16 14:28 ->
//   2026-11-17 19:11, the exact moment a browser tab was reopened)
//   whenever nobody had the app open. The "Loop active · 10 min cadence"
//   badge in the UI was misleading — it was only ever active while a tab
//   was open.
//
// What it does:
//   Scheduled by `pg_cron` every 10 minutes
//   (supabase/migrations/20261117201000_auto_terminologist_server_side_cycle.sql),
//   independent of any open tab. Calls the SAME shared cycle
//   (`../_shared/auto-terminologist-cycle.ts`) the React hook calls — no
//   forked copy — using a service-role client. Races the open-tab hook
//   for the same DB-backed `auto_terminologist` lease (claimLease), keyed
//   by a holder id unique to this invocation, so the two trigger paths
//   can never double-run a cycle; whichever claims it for a given
//   ~10-minute window runs it.
//
// Mode: POST {} — the only mode. No per-MRN/force options (unlike
// ghost-discharge-worker) since this isn't patient-scoped.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import {
  claimLease,
  heartbeatLease,
  runAutoTerminologistCycle,
  runContentAuthoringOnly,
} from "../_shared/auto-terminologist-cycle.ts";
import { runAllergenClassPacketPass } from "../_shared/allergen-class-packets.ts";
import { createVsacClient } from "../_shared/vsac-client.ts";
import { parseStageMode } from "../_shared/vsac-discovery.ts";
import { shouldRun } from "../_shared/terminologist-schedule.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// The same UMLS key `umls-proxy` uses (Supabase secrets are project-wide).
// Read HERE, server-side, so the VSAC discovery pass never needs a new
// publicly-callable proxy action and the key never reaches a browser.
const UMLS_API_KEY = Deno.env.get("UMLS_API_KEY") ?? "";
// preview (default when unset) | draft | off — see the publish-gate note in
// _shared/auto-terminologist-cycle.ts. `draft` is an explicit opt-in; unknown
// values fail safe to preview.
const VSAC_AUTO_STAGE_MODE = parseStageMode(Deno.env.get("VSAC_AUTO_STAGE_MODE"));
// Phase 1b packet verification. SNOMED CT is checked against a public FHIR
// terminology server (default https://tx.fhir.org/r4; override with
// SNOMED_FHIR_BASE) and, if that cannot be calibrated, against UMLS with the
// key above. RxNorm is checked against RxNav (no key). No secret is logged.
const SNOMED_FHIR_BASE = Deno.env.get("SNOMED_FHIR_BASE") ?? "";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // The cron fires at 05:00, 06:00, 17:00 and 18:00 UTC; only the 06:00 and 18:00 Irish-time ones run a sweep.
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    /* no body: a manual call */
  }
  // Content authoring has its own invocation and time budget (see runContentAuthoringOnly): no lease, because
  // it only writes content that is the same whichever run writes it, and it must not wait behind the main cycle.
  if (
    body &&
    typeof body === "object" &&
    (body as { authorContent?: unknown }).authorContent === true
  ) {
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    try {
      const out = await runContentAuthoringOnly(admin, {
        snomedFhirBase: SNOMED_FHIR_BASE || null,
        umlsApiKey: UMLS_API_KEY || null,
      });
      return json({ ok: true, ran: true, contentAuthoring: out });
    } catch (e) {
      console.error("[auto-terminologist-cycle] content authoring failed", e);
      return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }
  if (!shouldRun(body, new Date())) {
    return json({ ok: true, ran: false, reason: "outside-sweep-slot" });
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Unique per invocation so a heartbeat from one overlapping invocation
  // (e.g. the previous cron tick still finishing when the next one fires)
  // can never renew a lease a *different* invocation now holds.
  const holder = `edge-fn:${crypto.randomUUID()}`;

  const claimed = await claimLease(admin, holder);
  if (!claimed) {
    return json({ ok: true, ran: false, reason: "lease-held-elsewhere-or-cadence-not-elapsed" });
  }

  try {
    await admin.from("auto_terminologist_log").insert({
      message: `${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} — Cycle started (edge function).`,
      action: "heartbeat",
    });

    // A fresh client per invocation: its request budget and circuit breaker
    // are scoped to this one cycle.
    const vsac =
      UMLS_API_KEY && VSAC_AUTO_STAGE_MODE !== "off"
        ? createVsacClient({ apiKey: UMLS_API_KEY })
        : null;
    const summary = await runAutoTerminologistCycle(admin, holder, {
      vsac,
      vsacStageMode: VSAC_AUTO_STAGE_MODE,
      // service-role client: may write vsac_authoring_packets. The terminology server answers the
      // concept-level coverage check (is this concept already inside an existing value set?).
      // Drug-allergy classes (Sulfa, Codeine, ...) are defined from RxNorm, not from ordered drugs. Runs before
      // the draft pass, which skips those requests. Deterministic: RxNav lookups only, no LLM.
      allergenClassPass: (c) => runAllergenClassPacketPass(c),
      requirementPackets: true,
      authorContentInCycle: false,
      draftPackets: { snomedFhirBase: SNOMED_FHIR_BASE || null, umlsApiKey: UMLS_API_KEY || null },
      // Phase 1b: deterministic background verification (no LLM); only a packet
      // that passes it can be authored. Writes the verification_* columns.
      verifyPackets: { snomedFhirBase: SNOMED_FHIR_BASE || null, umlsApiKey: UMLS_API_KEY || null },
      // Phase 1c: deterministic promotion of auto drafts (seed codes resolved against RxNav / the FHIR
      // terminology server, relevance-checked, consumer matched) and the move to Ready to author once a
      // promoted packet has passed verification. Runs just before the verification pass. No LLM.
      promotePackets: {
        snomedFhirBase: SNOMED_FHIR_BASE || null,
        umlsApiKey: UMLS_API_KEY || null,
      },
    });
    return json({ ok: true, ...summary });
  } catch (e) {
    console.error("[auto-terminologist-cycle] cycle failed", e);
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  } finally {
    // Release the lease (negative lease -> leased_until moves into the
    // past) so the next scheduled run — or the open-tab hook — doesn't
    // have to wait out the full TTL. Awaited here (unlike the hook's
    // fire-and-forget `releaseLeaseBestEffort`) since the function
    // instance can be torn down right after this handler returns.
    await heartbeatLease(admin, holder, -1000);
  }
});
