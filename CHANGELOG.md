# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Earlier project history predates this changelog and is not reconstructed here — entries start from
2026-09-18.

## [Unreleased]

### Added

- One data table (`components/ui/data-table.tsx`): sticky header, sorting, filter, column hide and resize, compact or
  comfortable rows, keyboard row navigation, CSV, and loading, empty and error states with retry. The layout is
  remembered per table in the browser. Used by the census, patient flow log, completed labs, dispatched medications,
  completed imaging, invoices, coverage gaps, users, audit log and value set library.
- Dark theme on every screen: follows the device, or the switch in the simulation strip. Colour tokens are checked for
  WCAG AA contrast in both themes by `theme-tokens.test.ts`. Paper is always printed light.
- Printable medication administration record and results (`/print/<mrn>?doc=mar|results`). These and the discharge
  summary repeat the letterhead, patient identifiers and synthetic-data line on every page.
- `npm run a11y`: axe-core over the main screens with invented data.
- Application shell (`src/components/shell`). A left rail lists the pages of the signed-in role, the last ten patients
  opened in this browser and every other page; it collapses to icons, and on a phone it becomes a bottom bar and a
  drawer. Ctrl/Cmd+K or `/` opens a search over patients (name, MRN, date of birth or part of it, diagnosis), pages
  and role or facility switches. Charts and sub-pages have breadcrumbs. The nursing and physician boards filter by
  department, acuity and status, and keep named filters, with their facility, in the browser. Facility, role and
  sign-out are in one menu in the top bar, beside the UTC time. A new page is added in `shell/nav-config.ts`.
- Clinical worklists at `/worklists`. Critical results (laboratory and imaging) are acknowledged with a read-back that
  must repeat the value, within 30 minutes, and read OVERDUE after that; the nursing and physician boards show the
  count. The medication list times first and repeat doses and marks them given in bulk, never a held, rejected, home or
  unverified order. There is a pharmacy waiting list, a nursing task list and a printable SBAR handoff per unit.
  A discharge from either board needs four attributed checks, no unacknowledged critical result, and a reason.
  Migration `20261223100000_clinical_worklists.sql`; until it is applied the worklists say they cannot be read and
  discharge from the boards stays blocked.

### Changed

- Counts on the lab, pharmacy, radiology, nursing, finance, ancillary and site manager screens show a placeholder while
  they load and a dash when they could not be read, never "0". A read that times out says so and offers a retry.
- The tab rows of the Command Center and the Admissions Desk are gone: the rail links to each section. Admissions Desk
  sections have addresses (`/admissions-board?tab=admit|roster|scheduling|beds`). Switching role now also switches the
  role that permission checks use; the old header menu only changed the page.
- Network Analytics is now two dashboards behind one switch, `?view=info|visuals`, over the same seven pages, filters,
  saved views and share links. Information (the default) holds every figure, list and table: sortable columns, a row
  filter on long tables, CSV of the rows on show, and new per-facility tables for flow, alerts, receivables and
  revenue plus the patients past target discharge by name. Visuals holds every chart on larger tiles; a chart title
  opens the matching table. The wall display rotates through Visuals. The blank band above the cohort tiles on the
  System Admin tab is gone. No database change.

### Fixed

- A new browser no longer closes waiting lab orders without a result, or gives waiting medications, while automation is
  off. The switch is unknown until it has been read, and no engine runs on an unknown switch; boards say "Checking
  mode" for that moment. When it can not be read, it is tried again every 15 seconds.
- The wall display no longer loses a key (Esc, arrows) pressed while the dashboard renders.
- React error #418 on the boards: the automation switch was read from the browser while the page was still taking over
  the server's markup.
- The discharge summary built on screen no longer says "NKDA" for a patient whose allergies are only on the patient
  record (320 of 995 patients on 2026-12-23).
- Invoices are filed under the principal diagnosis the chart supports instead of the first coded condition, which was
  R69 (illness, unspecified) on about half of them. The order is: documented diagnosis, a disease or injury recorded
  for the encounter, the symptom in the presenting complaint, a chronic condition, then R69. Charge and
  risk-adjustment lines are unchanged. Migration `20261222190000_principal_diagnosis.sql` recodes unpaid R69 invoices
  only and logs each change.
- Medication safety: the database now checks every medication order on every path (`medication_safety_gate`). A drug
  that conflicts with a charted allergy, or an antithrombotic for an acute stroke before a head CT excludes
  haemorrhage, is held with its safety alert and cannot be dispensed or administered unless a named person overrides
  it with a reason. Home medications are recorded as `Home Medication`, never given automatically. Automatic alert
  decisions are signed "Auto (simulation)", never a doctor, and never override an allergy alert. A pharmacist
  verification is recorded before a dose is dispensed. Order entry warns when a drug is chosen, has dose, route,
  frequency and an imaging tab, and closes its suggestion list on select; suggested order sets can be ordered, and
  dismissing one needs a reason. Migration `20261222160000_medication_safety.sql`.
- Simulated data and chart content are coherent (QA B-004 to B-007, B-011 to B-015, B-028, B-034, B-035). One vitals
  model (`src/lib/vitals.ts`) feeds the nursing board, physician board, telemetry strip, "Vitals: Current" and the
  flowsheet, with units, reference ranges and H / L / critical text; a missing value is unknown, never critical.
  Differentials, care goals, diet, precautions, nursing priorities and teaching come from the patient's diagnosis
  scenario. The allergy strip lists every allergy type, the problem list is built from active conditions plus the
  working diagnosis, the discharge note starts empty with required pending-results and medication reconciliation
  checks, and hemoglobin uses a range by sex. Migration `20261222170000_data_realism.sql` makes generated names match
  sex, spreads birthdays over the year, avoids repeated names in a facility, fits history to age, and replaces
  non-billable ICD-10-CM codes.
- Workflow consistency: `/office` asks for the IT admin passcode before it shows or loads anything. Every lab row
  shows its LOINC code and name, and the database codes a lab row from its test name when the writer gave no code
  (migration `20261222180000_workflow_consistency.sql`). Booking has a patient search, a physician list, a visit length
  and plain status names. Cross-Map Studio falls back to a local SNOMED CT and ICD-10-CM map. Site manager counts the
  last 36 hours, shows real patient load per clinician and takes pay rates from the staff directory. Physicians get
  built-in lab panels while none is published. Imaging shows SNOMED, CPT and contrast on the order, in the queue and on
  the invoice, and Finance shows the primary diagnosis Analytics counts. Chart, medication, finance and audit times are
  in UTC and say so.
- Interface: the patient banner (name, age and sex, MRN, allergies, code status, location) stays in view at every
  width and prints; the chart, Admissions Desk and Finance board fit a phone; every dialog fits a short window,
  scrolls inside, traps focus and closes on Escape; chart search and the chart Menu work; census search covers the
  diagnosis; one format for dates ("22 Dec 2026"), times ("14:05 UTC"), money ("$1,296.75") and tab titles
  ("SPEHR · Page"); value set counts show a skeleton until they are read; failed dictionary reads offer Retry. A
  "SIMULATION · SYNTHETIC DATA" strip heads every screen and printed page. Red marks clinical severity only.
- Network dashboard: the most-ordered lists are complete for every facility and window, close with an "Other" row
  and show one bar per drug whatever its salt; value set uses also count the uses that name a set in their
  settings; the authoring pipeline leaves out finished packets; labels say what a figure really covers. Migration
  `20261222150000_network_dashboard_qa_fixes.sql`.
- Lab LOINC codes: "Lactate" results no longer carry 2532-0 (lactate dehydrogenase) or the invalid 2519-9;
  they use 2524-7. "PT/INR", whose value is an INR, uses 6301-6 instead of 5902-2 (prothrombin time in
  seconds). The simulated arterial blood gas pH uses 2744-1. `lab-loinc-map.ts` no longer reads "Hemoglobin
  A1c", "Urine WBC", "Synovial Fluid WBC" or "Creatine kinase MB" as hemoglobin, blood WBC or total CK, and
  eight wrong suggestion codes on the System Admin audit are corrected. Migration
  `20261222140000_lab_loinc_fixes.sql` corrects the function and the existing rows.
- Coded-data defects (Phase 0 audit): cephalosporin allergens (cefazolin, ceftriaxone, cefepime,
  cephalexin, cefuroxime, cefdinir, "cephalosporin") no longer map to SNOMED 764146007 "Penicillin" in
  `allergen-map.ts`; they use SNOMED codes validated active in the International 20260701 release. Other
  allergen-map entries whose codes failed the same validation (iodine/contrast, tree nut, dairy, sulfa,
  NSAID/ibuprofen, codeine, morphine/opioid) are flagged `needsReview` but unchanged pending terminologist
  sign-off. New `lab_results` rows now carry the order's LOINC at creation. `fhir-bundle.ts` /
  `fhir-outbound-poll` no longer map "Troponin T" to 89579-7 (which is Troponin I, high sensitivity).
  PMH "GERD" now codes K21.9 instead of the non-billable K21.0 "with esophagitis". One additive migration
  (`20261203130000_fix_coded_data_defects.sql`) backfills `lab_results.loinc_code`, corrects existing
  cefazolin/GERD rows, and moves 82 malformed `medical_terminology` rows to `medical_terminology_quarantine`;
  every data change is logged in the new `data_fix_log` table.
- Discharge summary fabrication (C4): the "Physical Examination on Admission" section no longer
  invents organ-system exam findings ("Pulmonary: Clear to auscultation bilaterally") that were never
  documented — it now cites only the real last-recorded `vitals` row, or says plainly that nothing is
  documented. "Condition at Discharge" and "Hospital Course" no longer assert unobserved claims
  ("afebrile, pain controlled, ambulating independently") when there is no real vitals/data to back
  them. The discharge footer's "Electronically generated and verified by S.P.E.H.R. AI Core" claim
  (nobody verifies it) is replaced with an honest "AI-generated draft — pending clinician verification."
  The signature block now prints the real ordering-physician-of-record and patient name instead of
  being blank. The FHIR Composition pushed to Medblocks (`buildDischargeTransactionBundle`) had the
  exact same fabricated exam/condition hardcoded independently of the markdown narrative — fixed there
  too, and real completed `procedures` are now passed into it (previously omitted entirely). The
  "Clinical Completeness Check" length-of-stay flag is no longer limited to a handful of high-acuity
  chief-complaint regexes — any sub-hour full inpatient stay now raises at least a warning.
- Discharge medication / allergy reconciliation (C3): the discharge medication list is now checked
  against documented allergies using Safety Alerts Engine's own Rule 1 matching helpers
  (`safety-alerts-matching.ts`, reused — not reimplemented). A conflict (e.g. Amoxicillin discharged to
  a documented Penicillin-anaphylaxis patient) raises a hard, visible CRITICAL flag in the "Clinical
  Completeness Check" section and forces that medication's reconciliation decision to `STOP`. Every
  discharge medication now carries an explicit `CONTINUE`/`STOP` decision instead of being
  auto-republished unchanged.
- Discharging clinician's note discarded (H7): the free text typed in the "Confirm Discharge" dialog
  is now woven into the generated discharge summary (and the FHIR Composition) as its own verbatim
  "Clinician's Discharge Note" section — previously it either replaced the entire generated narrative
  wholesale (discarding the real meds/labs/procedures/safety-flag sections) or, in the physician-board
  "View Summary" print view, was read from the database and then explicitly discarded (`void note`)
  in favor of a narrative rebuilt purely from the structured chart.
- Doubled lab label (L19): a `result_value` that already embeds its own test-name prefix (e.g.
  "Hemoglobin: 14.6 g/dL" from a manually-finalized lab row) no longer doubles up against the bolded
  label printed next to it ("Hemoglobin: Hemoglobin: 14.6 g/dL").

### Removed

- Lovable dependency fully removed from the codebase: no `@lovable.dev/*` packages, no `.lovable/`
  directory, no Lovable preview-auth broker, no Lovable-generated MCP routes. The app's own MCP server
  (`/mcp`, 3 tools) now runs on the official `@modelcontextprotocol/sdk`.
- `.env` untracked from git (was previously committed; now removed and covered by an explicit
  `.gitignore` rule, see below).

### Changed

- AI concept extraction (`nlp-extract-concepts` Edge Function) switched from OpenAI to Google Gemini
  (`gemini-3.5-flash-lite`, free tier) via a raw `fetch` call. Env var renamed `OPENAI_API_KEY` →
  `GEMINI_API_KEY`; fallback contract unchanged (429/error → `{concepts: [], error: ...}`, HTTP 200).
- `www.spehr.live` custom domain added alongside `spehr.live`.
- Supabase client error messages (`src/integrations/supabase/client.ts`,
  `client.server.ts`, `auth-middleware.ts`) updated to reference plain environment variables instead of
  "Connect Supabase in Lovable Cloud."
- Site metadata in `src/routes/__root.tsx`: `author` meta tag changed from "Lovable" to "S Group";
  `twitter:site` (`@Lovable`) removed.
- Comment in `src/routes/api/public/umls-search.ts` updated to no longer reference Lovable auth.
- `codeShapeMatches` in `src/hooks/useAutoTerminologist.ts` exported (was module-private); the pending
  `terminology_requests` query now also selects `requested_at`.
- `package.json` gains an explicit `engines` field (`node: "^20.19.0 || >=22.12.0"`).

### Added

- `.gitignore` now explicitly excludes `.env`, `.env.*` (with a `.env.example` exception) to prevent
  secrets from landing in git history.
