# 3. Operational screens

Judged at 1440x900 with the fixture census. My extra shots are in `scratchpad/ops/`. Paths are under `src/`. Abbreviations: PQ = `routes/pharmacy-queue.tsx`, LB = `routes/lab-board.tsx`, RB = `routes/radiology-board.tsx`, AB = `routes/admissions-board.tsx`, AD = `routes/admin-dashboard.tsx`, FB = `routes/finance-board.tsx`, ADM = `components/admissions/`. **[NEW]** = needs a new column.

## Verdict

The data is good and `DataTable` is already most of a work queue. What gives it away: orders shown as tall cards under stacked banners, labels that describe the software ("Auto-Result", "Ring-fenced queue"), and missing working columns even where the data exists. Four defects are patient-safety problems and come before any restyling (D1-D4).

| Screen         | First row at y              | Row height      | Work rows visible | Target      |
| -------------- | --------------------------- | --------------- | ----------------- | ----------- |
| Pharmacy queue | 259 px                      | 96-150          | 6                 | 22+         |
| Laboratory     | 275                         | 118             | 5                 | 22+         |
| Radiology      | 275                         | 154 (open: 386) | 2                 | 14 + detail |
| Census         | 326                         | 60              | 8                 | 22+         |
| Finance        | 399                         | 100             | 1 (fixture has 1) | 22+         |
| Site manager   | no work list above the fold | -               | 0                 | see below   |

Pharmacy, lab and radiology spend 135 px on breadcrumb, heading and ribbon that repeat each other: pharmacy names the facility 4 times.

## DEFECTS

**Safety**

| #   | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                      | Where                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| D1  | **A held order can be approved.** Held rows are unclickable, but the page auto-selects the first row, held or not. With a held order newest, amoxicillin for a penicillin-allergic patient opened with Approve enabled and one click approved it (reproduced on the mock backend, which has no triggers). From reading the migration, the live trigger should re-hold it, but the toast still says "released to MAR" and `verified_by` stays set. | PQ:333, 526, 833; trigger in `20261223150000_order_safety_hardening.sql` |
| D2  | **Pharmacist cannot see why an order is held, or the patient's allergies.** The verification panel loads neither; the held row shows only "Risk 90/100".                                                                                                                                                                                                                                                                                          | PQ:500-522 (query), 662-673 (disabled)                                   |
| D3  | **A lab report can be released with no result.** "Run Sample" knows only 5 panel names; the queue holds Lactate, WBC, Hemoglobin, Platelets, CRP. It shows an empty table, then posts `"Lactate: Resulted"` as the official report (reproduced).                                                                                                                                                                                                  | LB:167, 477-491, 506                                                     |
| D4  | **Clicking a caption records an allergy.** `Field` wraps chip groups in a `<label>`, so clicking "Environmental / Food Allergies" switches on Latex (reproduced). Same for Character (Sharp). The first chip also gets the wrong screen-reader name.                                                                                                                                                                                              | ADM`AdmitPatientModal.tsx`: 852                                          |
| D5  | Held drug name cut to "Amox" ("Amoxici" on phone); when that row is selected its text is white on pale grey.                                                                                                                                                                                                                                                                                                                                      | PQ:683, 732                                                              |
| D6  | Already dispensed orders sit in "Pending Verification" and can be approved, which moves them **back** to Approved (reproduced on the mock).                                                                                                                                                                                                                                                                                                       | PQ:304, 309                                                              |
| D7  | Allergies nobody asked about read "No known drug allergies (NKDA)", and the admission note is written with NKDA. The chart banner says "Not recorded" for the same patient.                                                                                                                                                                                                                                                                       | `AdmitPatientModal.tsx`:528; `lib/intake-record.ts`:550                  |
| D8  | "mi" is matched inside words, so "ische**mi**c stroke" and "hyperglyce**mi**c" get a critical troponin.                                                                                                                                                                                                                                                                                                                                           | LB:100                                                                   |
| D9  | Submitting a lab overwrites the real collection time with the result time.                                                                                                                                                                                                                                                                                                                                                                        | LB:530                                                                   |
| D10 | An "Ordered" lab can be run, but submit only accepts "Processing", so it fails with "already finalized" and drops the draft.                                                                                                                                                                                                                                                                                                                      | LB:534                                                                   |

**Contradictory or wrong**

| #   | What                                                                                                                                                          | Where                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| D11 | Site manager says **0** orders pending verification; pharmacy says **6**. Counts one legacy status only.                                                      | AD:318                                                  |
| D12 | Desk: "No one else is booked for today", 0 to arrive. Scheduling, same moment: one booking "Today", 19:00 EST. One uses the UTC day, the other the browser's. | `DeskHome.tsx`:37; AB `startOfLocalDay`                 |
| D13 | Two people signed in at once: top bar shows ER (Elena Rostova, PharmD) while lab says Sarah Collins and radiology Dr. Iyer.                                   | `routes/index.tsx`:71-77                                |
| D14 | Room/Bed typed on the admit form is ignored; the first free bed is taken.                                                                                     | `AdmitPatientModal.tsx`:347; `lib/admit-patient.ts`:124 |
| D15 | Paid invoice shows "Paid in Full" twice and "TOTAL DUE $1,296.75".                                                                                            | FB:1054                                                 |
| D16 | 25-hour stay prints "2 day(s)".                                                                                                                               | FB:92                                                   |
| D17 | If charge lines fail to load, the invoice shows "(0)" charges against a full total, with no error.                                                            | FB:813-815                                              |
| D18 | "Radiologist" and "Processed by" print the facility's current staff member on every row, not who did it.                                                      | RB:196; FB:1069                                         |
| D19 | Chart axis unreadable: complaint sentences rotated and clipped at both ends. Titled "Acuity Mix" but counts complaints.                                       | AD:1048, 1068                                           |
| D20 | Finance action column is cut off at 1440 px; on Settled, the total too ("$1,29").                                                                             | FB:392                                                  |
| D21 | Pharmacy list title is itself cut: "Pending Verifi...".                                                                                                       | PQ:643                                                  |
| D22 | Invoices are read for all facilities with no limit handling, so totals go wrong past the API's 1000-row page.                                                 | FB:131-138                                              |
| D23 | Bed board stops at 20 beds while the desk counts all.                                                                                                         | `BedManagementBoard.tsx`:121                            |
| D24 | Pharmacy: rejected orders listed under "Dispatched Medications"; the "Dispensed" count is really administered.                                                | PQ:603, 871                                             |
| D25 | Desk lists 8 of 18 admissions without saying so.                                                                                                              | `DeskHome.tsx`:249                                      |
| D26 | Census log help says "across the network"; it is one facility. The Discharge Time column reads "Active".                                                      | `PatientFlowCensusLog.tsx`:847, 774                     |
| D27 | Relief roster can reuse a name: Sarah Jenkins is both RN on duty and next-shift Admin.                                                                        | AD:187                                                  |
| D28 | "TLS 1.3", "HIPAA mode", "Network secure", "Audit-logged session" are fixed text, checked by nothing.                                                         | `routes/index.tsx`:115-121, 245                         |

Not a product defect: CT Head showing CPT 71046 / "Plain chest X-ray" comes from `e2e/shots/census.ts`, which copies the chest X-ray's code. Fix the fixture.

## Shared work-queue pattern

Build one `WorkQueue` around `components/ui/data-table.tsx`, which already has sorting, filtering, column choice, resizing, CSV, row activation and keyboard movement. Missing: single-line cells, a selected-row state, and default compact density.

| Region       | Height                          | Content                                                                                                                                                 |
| ------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title bar    | 36                              | Queue name, count ("Verification queue: 6"), last refreshed. Right: actions for the selected row, then Refresh, Columns, Export                         |
| Filter row   | 32                              | View tabs with counts, search, 2-4 dropdowns, "Clear". Same place on every queue                                                                        |
| Table header | 26                              | Sentence case, sticky                                                                                                                                   |
| Rows         | **28**                          | One line, 12.5-13 px, tabular numerals. Ellipsis allowed on patient, diagnosis and exam (full text on hover); **never on drug, dose, result or status** |
| Detail pane  | Right, 420 px, or bottom 280 px | Opens on row select; the list stays in place                                                                                                            |
| Status line  | 22                              | "6 of 6. Oldest 18 min. Refreshed 22:34"                                                                                                                |

- With the 24 px simulation strip and 48 px top bar, the first row starts at 166 px, leaving about 25 rows.
- **Order:** priority, then oldest first. All three department queues are newest first today (PQ:322, LB:373, RB:132), which buries the longest wait.
- **Colour:** neutral surfaces. Red only for STAT, critical and held, always with the word. Selected row: pale blue fill, no navy block. No stripe unless critical.
- **Times:** "22:16" today, "20 Dec 22:16" otherwise, zone named once in the header. Seconds only in the detail pane.
- **Patient cell:** "Anderson, Julia"; then MRN; then age/sex. Same order everywhere.
- **Keyboard:** up/down moves, Enter opens, Esc closes.
- **States:** skeleton rows; "No orders waiting"; error line with Retry, keeping old rows.
- **Phone:** two-line rows (patient and status; item and time), detail as a full page.

Delete `ModuleRibbon` and `SectionHeader` (`components/ClinicalShell.tsx`:34, 86-90; also used by `physician-board.tsx`). "AI Engines" (`BoardShell.tsx`:40) should read "Automation: on" in the status line.

## Gateway

**Breaks the illusion:** neon grid and radial glows, a 200 px seal, "S.P.E.H.R", an extra click through a single-choice hub, "Launch Clinical Workspace", "Auto-binds Clinical Pharmacist Identity", invented security badges (`index.tsx`:92, 135, 138, 205, 240). The honest disclaimer is the least readable text (:162). The light theme is ignored.

**Keep:** no password, facility specialty, named staff, disabled button until a role is chosen.

**Target:** one plain screen, theme aware, 720 px panel on a flat neutral background.

```
[logo 32px] SPEHR   S Group Private Network            Training environment
--------------------------------------------------------------------------
Facility     [Memorial Hospital: Emergency and general medicine      v]
Department   [filter...]
  Department              Job role             Signing in as
  Nursing, 4B MedSurg     Registered nurse     Sarah Jenkins, RN
  Internal Medicine       Attending physician  Dr. Robert Patel
  Central Pharmacy        Pharmacist           Elena Rostova, PharmD
  Central Lab             Lab technician       Sarah Collins, CLT
  Central Radiology       Radiologist          Dr. Priya Iyer, MD
  Patient Access          Registrar            Hannah Brooks
  Operations | Revenue Cycle | System Administration ...
Password     Not needed. This is a simulation.
                                                   [ Log in ]
--------------------------------------------------------------------------
Every patient, result and staff member here is invented. Not for clinical use.
```

- Rows 32 px, from `STAFF_BY_FACILITY` (name, `ward`, `roleLabel`). Double-click or Enter logs in; last choice preselected from localStorage.
- Splitting ancillary into three rows fixes D13: store `PharmD`, `Lab` or `Rad` and open that queue. `shellRoleFromStored` (`shell/nav-config.ts`) already accepts all three. The top bar should then show the person, not "Clinical Ancillary Services".
- No password box: a fake one invites people to type a real password.

## Ancillary hub

**Breaks:** three coloured-edge cards with spaced capitals, "Open Workspace" badges that look like buttons, "Mode: Unified" and a software footnote (`ancillary-services.tsx`:160, 198, 216-230, 266, 284). Counts appear twice. **Keep:** a failed count is never shown as 0.

**Target:** drop it from the login path. If kept, one table: Department | Waiting | STAT | Oldest | Held or critical | Completed today. Three 32 px rows, each opening its queue.

## Pharmacy

**Breaks:** cards instead of a grid; no patient name in the queue (MRN only); 9 px `Ord > Vrf > Dsp > Adm` strip that is empty for every new order (PQ:755); pill emoji (PQ:873); "Approval routes status to Approved" (PQ:860); "Risk 90/100, will auto-reject" (PQ:700). A drug-allergy hold says "waiting for result" because `SlaCountdown` words every long hold that way. Reject asks for no reason.

**Keep:** list plus detail, compare-and-swap on save, real `verified_by`, honest "Not recorded".

**Target:** tabs: To verify | Held | Verified | Rejected.

| Column                             | Width        | Source                                                                                            |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------- |
| Priority                           | 64           | **[NEW]** on `medication_orders`; until then STAT when `frequency` is STAT/ONCE/NOW, else Routine |
| Ordered / waiting                  | 60 / 56      | `created_at`                                                                                      |
| Patient, MRN, age/sex              | 150, 96, 48  | `patients` by MRN                                                                                 |
| Location                           | 64           | `patients.room`                                                                                   |
| Medication, dose, route, frequency | flex min 260 | exists                                                                                            |
| Allergies                          | 130          | `allergies` + `patients.allergies` via `allergyList()`; red if it conflicts                       |
| Renal                              | 72           | eGFR (CKD-EPI 2021) from latest creatinine, age, sex. Creatinine clearance needs weight **[NEW]** |
| Alert                              | 110          | `clinical_safety_alerts.kind`                                                                     |
| Prescriber                         | 120          | `ordering_physician`                                                                              |
| Status                             | 100          | exists                                                                                            |

Detail pane, top to bottom: patient line; allergies with reactions; order, `indication`, `duration`; alert text (`allergy_name`, `family`, `severity`); active medications; creatinine, K, eGFR, INR with times; then **Verify**, **Reject...** (reason required, **[NEW]** to store), **Contact prescriber** **[NEW]**. Held: Verify replaced by "Held: drug-allergy, penicillin". Orders have no due time: show the wait, do not invent one.

## Laboratory

**Breaks:** five visible orders on 118 px cards, "⚙️ Run Sample (AI Autogen)" on every row, "Ring-fenced queue", filing-cabinet emoji (LB:629, 702, 790). No specimen grouping. Results are a sentence containing `[NORMAL]`.

**Keep:** LOINC, sex-specific ranges, true counts beyond the row cap, critical marking in words.

**Target:** tabs: To collect | In process | To verify | Resulted | Critical.

| Column                          | Width       | Source                                                                |
| ------------------------------- | ----------- | --------------------------------------------------------------------- |
| Priority                        | 64          | `lab_orders.priority`                                                 |
| Accession                       | 104         | **[NEW]**; until then a stable number from the order id, display only |
| Specimen                        | 110         | `specimen`, else mapped from test                                     |
| Patient, MRN, location          | 150, 96, 64 | exists                                                                |
| Test                            | flex        | exists; LOINC moves to detail                                         |
| Collected / Received / Resulted | 64 each     | `collected_at` / **[NEW]** / `resulted_at`                            |
| Result, flag, range             | 90, 40, 110 | `results_data`                                                        |
| Status, ordered by              | 90, 120     | exists                                                                |

Group same-patient, same-time orders under one accession. Row actions: Collect, Result, Verify. Resulting opens an entry grid (component, value, unit, flag, range, previous) with "Fill simulated values" as a small secondary button. Critical results link to the read-back flow already in `/worklists`. `priority` and `specimen` come from migration `20261223110000`; confirm it is live.

## Radiology

**Breaks:** two orders visible; amber fill on the selected order looks like a warning (RB:330); lowercase "ordered" (RB:360); picture-frame emoji (RB:439); newest first. The report form sits inside the list, with findings optional and in monospace.

**Keep:** required impression, CPT from the billing lookup, contrast wording.

**Target:** tabs: Ordered | To read | Final | Critical. Modality filter: All, CT, MR, XR, US.

Columns: Priority 64 (`priority`) | Accession 100 (`accession_no`) | Modality 48 | Exam flex | Contrast 70 | Patient 150 | MRN 96 | Age/sex 48 | Location 64 | Indication 180 | Ordered 64 | Performed 64 **[NEW]** | Read status 100 | Read by 120 **[NEW]**; until stored, use `radiologistFor()`, stable per order.

Read status: Ordered, Preliminary (`pending_report` set), Final. The pane shows indication, prior studies for that MRN (exists), then Technique / Comparison / Findings / Impression, a "Critical finding" box, **Save preliminary** and **Sign report**. No image viewer: say "No images in the simulation". This query names its columns: confirm `priority` is live first.

## Admissions

**Desk.** Closest to real already; keep its wording and links. Replace the four 91 px tiles with one 32 px summary line. Arrivals should be a table (Time | Patient | Service | Provider | Status | Check in) and Admitted should add MRN, class, payer.

**Registration form.** It mixes a registrar's job with a clinician's: HPI severity sliders and family history are not collected at a desk. Capital labels, 36 px fields, amber "Auto-Fill", "Opening admission form..." behind the dialog (AB:145). No patient search first, which is how duplicate records are made.
_Target:_ full page, left steps: **Find patient** (name, DOB; matches listed) > Demographics > Visit (class, service, attending, admission source, complaint) > Coverage > Bed (pick from available) > Review. 28 px fields, sentence-case labels, 3 columns. Clinical history becomes an optional "Nursing intake" section. "Fill sample data" in a menu. Make DOB primary; derive age.

**Census.** Address, wrapping to two lines, doubles every row (AB:223).
_Target:_ Location 64 | Patient 160 | MRN 96 | DOB 90 | Age/sex 48 | Visit no. 110 | Class 70 | Service 110 | Attending 130 | Diagnosis flex | Payer 110 | Code status 70 | Admitted 100 | LOS 48 | Status 80. Sources: `assigned_department`, `attendingFor()`, `insurance_provider`, `code_status` exist. Visit number and class are **[NEW]** (interim: display-only number; all "Inpatient"). Default to Admitted; Discharged is a tab.

**Scheduling.** Full date in Start and End, "Reception" chips, a status dropdown beside the status badge, and a time-zone disclaimer (AB:592, 806, 853, 923).
_Target:_ provider-by-time day grid, 15-minute slots of 20 px, columns from `physiciansFor()`; list view as the shared queue; actions Check in, No-show, Reschedule. One facility clock for the whole app **[NEW]** facility time zone, or UTC throughout until then.

**Bed board.** Occupied beds in saturated blue make normal the loudest colour; each 110 px card holds a name and MRN. Full screen hides navigation. "1s remaining" exposes the simulation clock.
_Keep:_ live updates, isolation from coded conditions, three EVS phases.
_Target:_ inside the normal page. Left: beds by room, 8 across, 56 px cells: `103-A | Anderson, J 64F | Card | Contact | DNR | LOS 1d`. White occupied, green outline available, hatched dirty, icon plus text for isolation. Right, 320 px: Pending discharges (`target_discharge_at`), Transfers (`patient_transfers`), EVS list (bed, phase, since). Header: Occupied 18/20, Dirty, Clean. Unit name, bed type and reserved/blocked are **[NEW]**.

## Finance

**Breaks:** four 82 px tiles, "Sync from Auto Doc", "FHIR R4 Invoice & ChargeItem" (FB:420, 528); one patient per 100 px row; no payer, though it exists. The patient's invoice prints `ChargeItem` and "Auto Doc pricing engine".

**Keep:** honest auto-pay warning, printable invoice, itemised lines with CPT, primary diagnosis.

**Target:** tabs: Unbilled | Billed | Paid | Coding review (today's coverage gaps, as a tab, not a second table).
Columns: Account 140 | Patient 150 | MRN 96 | Payer 110 (`patients.insurance_provider`) | Financial class 90 (mapped) | Discharged 80 | LOS 48 | Principal dx 70 (code only, name on hover) | DRG 60 **[NEW]** | Charges 90 | Balance 90 (0 when paid) | Age 56 | Status 90 | Origin 80. Row opens the account; no button column, which fixes D20.
Aging: invoices auto-settle after 3 hours, so 30/60/90-day buckets would always be empty. Use "Under 1 h, 1-3 h, Over 3 h". Summary line: Unbilled, Outstanding, Collected (of which simulated). Statement: "Balance due $0.00" with a payment line.

## Site manager

**Breaks:** 2,600 px of stacked cards; emoji headings (AD:673, 781, 864, 1014; `PatientFlowCensusLog.tsx`:844); "✅ Approve", "❌ Deny" (744, 759); census shown three times (18, 18, 18 active); "Rate not on file" twelve times; a large empty transfer box.

**Keep:** the plain statement that staffing is simulated; transfer retry handling.

**Target:** house-supervisor page, one screen. Summary line: Census 18/20, Admits, Discharges, Pending discharges, Dirty beds. Then a department table: Department | Census | Pending in | Pending out | Isolation | RN need at 1:5. Right pane: Transfers (one line when empty), Backlogs (pharmacy, lab, radiology: waiting and oldest, using the **same status list** as each queue). Staffing: six-row table (Role | On duty | Next | Load | Need). Chart: horizontal bars by department. Census log: a link.

## Twelve changes, by realism gained per effort

| #   | Change                                                                                     | Gain      | Effort    |
| --- | ------------------------------------------------------------------------------------------ | --------- | --------- |
| 1   | Fix D1-D10 before restyling                                                                | Trust     | M         |
| 2   | Remove ribbon, gradient headers, emoji, spaced capitals                                    | High      | S         |
| 3   | 28 px single-line rows by default; short times; "Last, First"                              | High      | S         |
| 4   | Plain-language pass: no "AI Autogen", "Ring-fenced", FHIR or column names (help icons too) | High      | S         |
| 5   | New login and department screen; ancillary split in three (D13, D28)                       | High      | S-M       |
| 6   | One status list and one "today" for every count (D11, D12, D24)                            | High      | S         |
| 7   | `WorkQueue` component; pharmacy first, with allergies, alert and renal in the pane         | Very high | M         |
| 8   | Lab on it, with accession grouping and an entry grid                                       | Very high | M         |
| 9   | Radiology on it, with accession and read status                                            | High      | S after 7 |
| 10  | Finance as one tabbed account queue with payer, balance, age                               | High      | M         |
| 11  | Bed board in the page, dense cells, EVS and discharge lists                                | High      | M         |
| 12  | Registration: patient search first, bed picker, clinical history apart                     | High      | L         |

None of the twelve needs a database change. Best later additions: medication priority and reject reason, lab accession and received time, radiology reader, visit number and class, DRG.
