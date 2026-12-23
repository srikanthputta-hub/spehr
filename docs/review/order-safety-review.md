# Order safety review (2026-12-23)

An adversarial first review of three drafts merged the same day: the order basket and CPOE (#186), the database
medication gate (#181) and the clinical worklists (#185). The database functions were read as they are live
(`pg_get_functiondef`), not only as files; they matched the migration files except for comments.

**How evidence was gathered.** "Test" is a test in this branch. The database tests are in
`src/lib/order-safety-hardening.db.test.ts`: they run the three original migrations and then the hardening migration in
PGlite, as the browser's role. Run without the hardening migration, 45 of the 62 tests that file had at that point
failed. "Live" is a read-only SELECT on the production database on 2026-12-23. Nothing was written to it.

**Fixed** means fixed in this branch. Database fixes take effect only when
`supabase/migrations/20261223150000_order_safety_hardening.sql` is applied, and FHIR fixes (M13) only when the
`fhir-outbound-poll`, `fhir-inbound-poll` and `fhir-inbound-webhook` edge functions are deployed.

## Findings, worst first

| ID | Severity | Component | Scenario | Evidence | Status |
| --- | --- | --- | --- | --- | --- |
| B1 | Blocker | `medication_allergy_conflict` | The gate knew an allergy only if a **published value set** covered it. Live, only penicillins, NSAIDs and iodinated contrast do. A patient allergic to cefazolin, morphine, codeine or sulfa could be given exactly that drug, with no alert in the database or in the basket. Brand names (Augmentin, Zosyn, Ancef, Percocet), second ingredients of a combination, "PCN"/"ASA", a drug known only by code or in a second name column, and allergies in `environmental_allergies` (contrast) also passed. | Live: the function returned no conflict for Cefazolin/Cefazolin, Morphine/Morphine, Codeine/Codeine, Sulfa/Bactrim and Penicillin/Augmentin; 228 active allergy rows had no set. One codeine-allergic patient had morphine administered. Test: "B1" (25+ pairs) | Fixed: a built-in class list and a same-substance match behind the value sets. The basket asks the same function. |
| B2 | Blocker | `clinical_safety_alerts` | The override reason was enforced only in the browser. With the public key anyone could insert or update an alert as `Overridden` by any text, reason ".", back-date it, turn a rejection into an override, detach an alert from its order, or lower its risk score. One screen signed overrides "Human Clinician". | Live: `pg_policies` insert/update `true`, no trigger on the table. Test: "B2" | Fixed as far as is possible without a login: named person, reason of at least five letters, final decisions, server time, a row in `audit_events`. **Not fixable here:** the name cannot be proven to be the caller's. |
| M1 | Major | `medication_safety_gate` | An upheld alert of any rule but the two the gate raises (bleeding, duplicate anticoagulant, stroke) did not stop an order still `HELD`: the next update to `Administered` went through. | Test: "M1" | Fixed |
| M2 | Major | MAR, worklists, basket | A scheduled drug becomes `Administered` at its first dose and then counted as closed. Nobody could discontinue it, its duration ("24 hours", "2 doses") was ignored, re-ordering it was at most a passive note, and the nurses' list kept asking for doses. A bleed on a later CT did not stop the next heparin dose. | Tests: "M2, M3", basket "M2" | Fixed: `stopped_at`/`stopped_by`; such drugs are listed as active; duration and head CT are checked per dose. **Left over:** the chart's new MAR grid (`src/components/chart/logic/mar.ts`, another owner) does not read `stopped_at` or `duration` yet, so it still draws a due dose that the database would refuse |
| M3 | Major | `mar_dose_gate` | The one-dose-per-due-time index trusts the browser's due time: a second dose one second "later" was accepted. A `mar_logs` row without an order skipped every check. A "Once" drug could be repeated. | Test: "M2, M3" | Fixed: interval since the last dose, with the order locked; chart check without an order |
| M4 | Major | `medication_stroke_ct_conflict` | "No midline shift, acute hemorrhage in the left thalamus" was read as **no** haemorrhage. A CT marked completed without a report, or with "See report.", counted as clear. | Test: "M4, M5". Live: none of the impressions in use has this wording | Fixed in SQL and TypeScript. Ambiguous text now reads as a bleed |
| M5 | Major | `is_antithrombotic` | Plavix, Eliquis, Xarelto, Coumadin, Lovenox, Activase, tirofiban and others were not antithrombotics. | Test: "M4, M5" | Fixed |
| M6 | Major | `medication_safety_gate` | A given dose could be rewritten (drug, patient, dose, time, nurse) or sent back to `Dispensed` and "given" again by a slower browser automation. `mrn` and `patient_mrn` could name two patients, only one of which was checked; an order with neither was not checked. A dose changed after verification kept it. | Test: "M6". Live: 0 mismatched, 0 without a patient | Fixed |
| M7 | Major | Cancelled orders | `keep_cancelled_order` skipped only status changes of exactly `Cancelled`: a result could be written to a cancelled lab, and `cancelled` in lower case was not final. The browser automation then added a `lab_results` row for the cancelled test. A pending alert on a cancelled order was still decided and could order a substitute. | Test: "M7"; `cascadeLab` read | Fixed (trigger, gate, `useAIAutomation`). The automation change has no test of its own |
| M8 | Major | `open_critical_results` | A critical value entered on the laboratory board is written to `lab_orders` only. It never reached the critical list, the badges or the discharge check. | Test: "M8". Live: 0 such rows today | Fixed |
| M9 | Major | Basket, stale chart | Signing used the chart read when the review opened. An allergy charted during a long review was only caught by the database, and a new interaction or duplicate not at all. | Test: basket "M9" | Fixed: everything is read and checked again at signature; a new warning stops it |
| M10 | Major | Basket, failed check | When the interaction check failed, the line could be signed with no reason, although interactions are checked nowhere else. With an unread chart, contrast, duplicates and conditions silently passed. | Test: basket "M10" | Fixed |
| M11 | Major | Duplicate detection | Two names of one drug in one basket ("heparin", "heparin sodium"), and an ingredient inside a combination, were not seen. The database index was case-sensitive. | Tests: basket "M11", "one open order per drug" | Fixed |
| M12 | Major | Dose defaults, weight | Every chart showed a made-up "1.58m / 78kg, BMI 31.2" (removed by #188 while this review was running). Combinations and long-acting forms got the plain drug's dose (Acetaminophen / codeine 650 mg; metoprolol succinate BID). Unknown drugs defaulted to PO **Daily**, which is the fatal error for methotrexate. No renal, child or per-kg check; "500", ".5 mg" and "5.0 mg" were accepted. | Tests: basket "M12". Live: no weight column exists | Fixed. The renal list is short and is not a dosing reference |
| M13 | Major | FHIR sync | A cancelled lab or imaging order was sent to partners as `active`, a held drug as `active`. A cancelled repeat could mask an earlier result. A partner's result for a cancelled order was dropped, and success was logged. | Test: `order-fhir-status.test.ts`; code read | Fixed in code. Ingest changes not tested; needs an edge function deploy |
| M14 | Major | Auto Doc imaging | Automation orders contrast CTs without looking at contrast allergies. | Live: 16 CT abdomen/pelvis **with contrast** for patients charted with a contrast or iodine allergy | **Not fixed.** The contrast statement is part of the composed report and drives the CPT code (billing, out of scope). Imaging has no hold status. The basket does ask for a reason, now also for "Radiologist decides" |
| M15 | Major | Alert resolution | When a **person** rejected an alert, the app ordered a substitute in that person's name: vancomycin "15 mg/kg" without a weight, or acetaminophen in place of a rejected anticoagulant. | Code read (`resolveAlertSideEffects`) | Fixed: a person's rejection orders nothing. No test of its own |
| M16 | Major | Home medication intake | Intake looked up "an order of this drug" in any status and overwrote it, so an inpatient order could lose its dose and prescriber. | Code read (`coding-pipeline.ts`, `admit-patient.ts`) | Fixed. No test of its own |
| M17 | Major | Order sets | The care tasks of an order set were announced as noted but never saved: `auto_doc_logs` has no insert policy. | Live: `pg_policies` shows SELECT only, and no `cds-order-set` row exists. Test: "logs care tasks" | Partly fixed: the log line is saved and a failure is shown. **Not fixed:** nobody's task list reads it |
| m1 | Minor | Duplicate guard | A home medication recorded in the last five minutes blocked the first inpatient order, and its note counted as accepting any duplicate. | Test: basket "m:" | Fixed |
| m2 | Minor | Favourites | After a change of clinician the previous one's recent orders stayed on screen, and a failed save could put a favourite in the wrong list. | Code read | Fixed. No test. Favourites stay readable and writable by anyone: there is no login |
| m3 | Minor | Accessibility | Tabs had no arrow keys, the review had no role, and focus was lost after "Remove all". | Browser check by keyboard | Fixed |
| m4 | Minor | Accessibility | Esc closes the window even while the search list is open (the basket is kept). Star buttons sit inside the list box. | Code read | Not fixed: shared dialog component |
| m5 | Minor | Grants | The browser's role held DELETE and TRUNCATE on the clinical tables. No policy or API route used them. | Live: `role_table_grants` | Fixed |
| m6 | Minor | Performance | No index on `patient_mrn` for medication and lab orders. | Live: sequential scan, 0.7 ms at 1,006 rows | Fixed, as a precaution |
| m7 | Minor | Override scope | One override covers rule 1 as a whole. If a drug conflicts with two charted allergies, overriding one covers both. | Code read | Not fixed: needs one alert per allergy |
| m8 | Minor | Interactions | Bleeding, duplicate-anticoagulant and condition rules run in the browser only. A direct API insert is held for allergy and stroke, not for these. | Code read | Not fixed: moving them to the database is a project of its own |
| m9 | Minor | Imaging duplicates | Two tabs can order the same exam at once; there is no unique index. | Code read | Not fixed: a repeat study is legitimate |

## Checked and found sound

- **Status paths.** An order inserted or updated straight to any status, with any capitals or spaces, reaches the gate. The
  weakness was in what the gate could recognise, not in getting round it.
- **Trigger order.** `trg_cancelled_is_final` sorts before the gate, so a skipped update raises no alert.
- **Silent skip.** Screens that act on one order compare the status they saw and count the rows changed, so they notice.
  It stays a skip: bulk writers (sweep, watchdog) must not fail as a whole over one cancelled order.
- **Re-ordering.** A rejected drug blocks a new order of the same name until it is discontinued, and the new order is
  checked again.
- **Sign all.** One failed line does not stop the others and stays with its reason. A second click while signing does
  nothing; from another tab the unique index refuses medications and labs.
- **Speed (live, `EXPLAIN ANALYZE`).** `open_critical_results()` 30 ms for the whole hospital; the added laboratory branch
  22 ms. The value-set lookup of the gate, as rewritten, 12 ms per order.

## Clinical choices to confirm

1. Penicillin allergy with a cephalosporin or carbapenem is a note, not a stop (cross-reaction about 2%), except where the
   side chain is shared (ampicillin/amoxicillin with cephalexin, cefaclor, cefadroxil).
2. Cefazolin allergy stops cefazolin only.
3. Sulfa allergy stops celecoxib, as its label does, but not furosemide or thiazides.
4. Codeine or morphine allergy stops the related opioids; tramadol, fentanyl and methadone get a note.
5. A latex allergy stops no drug. Vial stoppers are not in the data.

The built-in list is a floor. Publishing governed value sets for sulfonamides, opioids and cefazolin is still worth doing:
the value sets are asked first, and the basket names the set.
