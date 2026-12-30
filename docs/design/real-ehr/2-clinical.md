# Clinical screens: does it look like a hospital system?

**Verdict.** The two boards say "web app" at first glance: KPI tiles, emoji pills, a telemetry ribbon, and 4 patients above the fold. The chart says "hospital system": banner, MAR grid, H/L flags, results by panel. Most gains need no database change.

Measured at 1440x900. Extra pictures: `/tmp/claude-0/s/753031417981/scratchpad/clin/`. Paths are relative to `src/`; `chart/` means `components/chart/`. "NEW DATA" marks what the code cannot supply today. The test data has no published board-alert value sets, so S1 shows the fallback path; I marked some drug orders verified or due to fill the medication lists.

## Density today

| Screen                    | First clinical row at y | Row height | Rows above fold     | Target                |
| ------------------------- | ----------------------- | ---------- | ------------------- | --------------------- |
| Nursing board             | 534                     | 89         | 4 of 18             | y 170, 40 px, 18 rows |
| Physician board (list)    | 391                     | 79         | 6 of 18             | y 170, 40 px, 18 rows |
| Worklists: medication     | 294                     | 55         | 11                  | y 196, 36 px, 19      |
| Tasks                     | 269                     | 39         | n/a                 | merge into Worklists  |
| Chart summary, with alert | 454                     | 33-51      | 3 problems, 6 drugs | y 230                 |
| Labs                      | 545                     | 41         | 7-8                 | y 230, 26 px, 25      |
| Vitals table              | about 1,740             | 49         | 0 without scrolling | y 230, 26 px          |
| MAR                       | 561                     | 105-127    | 3                   | y 260, 52 px, 12      |
| Order list                | 654                     | 33-51      | 6                   | y 230, 28 px, 23      |
| Notes (first signed note) | 672                     | n/a        | 2                   | list and reader       |

The chart spends 249 px on six bars (simulation strip 24, top bar 48, breadcrumb 29, black toolbar 47, banner 60, tabs 41). Alert (107) and search (48) follow.

## Shared causes

| Element                                                    | Where                                                                                                | A real EHR                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Green "AI Engines" badge on every page title               | `components/BoardShell.tsx:13-43`                                                                    | Nothing. Show only a "Downtime / Manual mode" notice, in Admin |
| Emoji in alerts: 🟢 🆘 🫁 🥶 📉 💨 🌡️ 🐢 ⚡ 🚨 ❤️ 🩸 🧠 🩺 | `lib/clinical-alert.ts:51-81`                                                                        | Plain words                                                    |
| Info circles showing SQL and table names to nurses         | `routes/nursing-board.tsx:604,620,639`; `routes/physician-board.tsx:546`; `routes/tasks.tsx:158,164` | Nothing, or a one-line definition on the header                |
| Navy gradient ribbon, pulsing dot, mono captions           | `components/ClinicalShell.tsx:8-107`                                                                 | One flat 28 px section header                                  |
| Rounded cards (base radius 10 px)                          | `styles.css:306`                                                                                     | 2-3 px corners, 1 px rules, no shadow                          |
| Green pills for finished work ("Reported", "Administered") | `chart/badges.tsx:12-43`                                                                             | Plain grey text                                                |
| "21 Dec 2026, 21:58 UTC" in every cell                     | `lib/format.ts:72`                                                                                   | "21:58"; zone stated once                                      |
| "MRN MRN-100001"                                           | `physician-board.tsx:568`                                                                            | "MRN 100001"                                                   |

---

## 1. Nursing board (`routes/nursing-board.tsx`)

**Breaks the illusion**

- Three tiles (594-641) use 90 px for 18, 2 and 2, with truncated captions. "Available beds" is labelled FILTER (927-933) but opens a window.
- Two search boxes 100 px apart (575-590).
- "Live · auto-refresh · connected" with a pinging dot (654-669). Footer about "live device telemetry" (846-849).
- "71female" (766); room "101-A" broken over two lines; complaint and heart-failure diagnosis both truncated (769-781).
- Five vitals stacked in one cell (109-120) force the 89 px row; no column can be scanned.
- Sorted by newest admission (398-402): beds read 101-A, 106-A, 105-A. A unit board reads in bed order.
- "Open Chart" and a discharge button on all 18 rows (820-836).
- 9 of 18 rows carry a blue "BP: Stage 1/2 range" pill (`clinical-alert.ts:79-80`), an outpatient category. 106/81 is flagged H.
- Missing: code status, allergies, isolation, length of stay, expected discharge, new or critical results, doses due.

**Keep:** occupied-bed census, value + unit + letter flag, left severity stripe, filters, honest loading and error states, discharge checklist.

**Target.** Title and tools share one 36 px bar: "4B MedSurg · 18 pts · 2 beds open · 1 critical result", find box, filters, list settings. Header 26 px. Sort by bed. Row 40 px, two lines at most. Clicking a row opens the chart; right-click or "⋯" holds the rest. Total 1,200 px:

| Column                     | px                     | Cell                                                                                                                                                                      |
| -------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bed                        | 56                     | **101-A**, no wrap                                                                                                                                                        |
| Patient                    | 190                    | **MARLOWE, Edith** / 71 F · 100001                                                                                                                                        |
| Code / allergy             | 120                    | "DNR" red if limited, blank if Full, amber "Code ?" if missing / "PCN, Sulfa", "NKDA" or amber "Allergy ?". Add `allergies, environmental_allergies` to the select at 353 |
| Diagnosis / service        | 190                    | Working diagnosis / department; complaint on hover                                                                                                                        |
| LOS / EDD                  | 76                     | "2 d 4 h" / "22 Dec" (`target_discharge_at`, exists)                                                                                                                      |
| HR, BP, RR, SpO₂, T, Taken | 44, 64, 40, 52, 52, 48 | Number and H/L; units in the header; amber abnormal, red critical                                                                                                         |
| Alerts                     | 150                    | All that apply, worst first: "Sepsis · Hypotension"                                                                                                                       |
| Results                    | 44                     | Red "1!" unacknowledged critical (`useOpenCriticals`), or a count of new results                                                                                          |
| Due                        | 44                     | Doses and tasks due, red if overdue (`loadUnitData`, `buildDoses`, `buildTasks`; the Worklists page already uses them)                                                    |
| ⋯                          | 30                     | Chart, MAR, handoff, discharge                                                                                                                                            |

NEW DATA: assigned nurse, attending, oxygen device, diet order, a full early warning score (needs oxygen and consciousness). Leave them out. Phone: drop the tiles, show the row as two lines; today the first phone screen has no patient.

## 2. Physician board (`routes/physician-board.tsx`)

**Breaks the illusion**

- The ribbon (397-432) is the strongest offender: "● CLINICAL SYSTEM · EDM | CENSUS 18 | VIEW Workspace". It repeats the screen, and "EDM" is wrong for inpatients.
- Clicking a patient selects them **and** opens a "Clinical Actions" window (492-495) with four large emoji tiles (904-952).
- "🔄 Refer / Transfer Patient" is the most prominent button (631-638).
- The "Patient Chart" view is an iframe (580-586) with a second simulation strip and toolbar inside.
- Orders split over three places: basket, "Lab Order Panels", "Radiology / Imaging Orders" (654-669).
- "Rule-Based Differential Suggestions (not AI-generated)" (671-737), after a fake 1.4 s delay (358).
- Password label "Master PIN (1234)" (977).

**Keep:** list beside detail, vitals per row, the order basket (allergy stop with a required reason, sig fields, review and sign).

**Target.** A rounding list.

- Left 560 px: the shared row, columns Bed 52, Patient 170, Diagnosis 150, HR/BP/SpO₂ 120, Alerts/Results 68. A click selects only; a double-click or Enter opens the chart.
- Right: shared patient header (60 px), then a snapshot in two columns: vitals with 24 h range; results since yesterday, abnormal first; active orders; unsigned items; last note, three lines. Buttons: Open chart, Orders, Note.
- Orders open in the existing window; panels and imaging become hits in its search.
- Differential: one collapsed line in the chart's Notes tab.

All data exists. "My patients" needs an attending field: NEW DATA.

## 3. Worklists (`routes/worklists.tsx`, `components/worklists/*`)

**Breaks the illusion**

- "Potassium: **Potassium: 6.9 mmol/L [CRITICAL]**" under a "CRITICAL lab" pill (`CriticalResultsWorklist.tsx:210-216`): said three times.
- "Acting as" (113-126) repeats the user menu.
- Overdue rows are pink edge to edge (`MedicationWorklist.tsx:223`); with 14 of 16 late, colour means nothing.
- One line per analyte: "Collect specimen: WBC", then "Hemoglobin", "Platelets" for the same patient.
- Handoff is four headings per patient at 300 px each: 3 patients a page.

**Keep:** read-back that must repeat the value, 30-minute clock, undo, "This list could not be read. It may not be empty", tabs in the address, print.

**Target.** Tabs with counts: Critical results 1 · Medications 16 (14 late) · Specimens 7 · Tasks · Pharmacy · Handoff. Row 36 px; red on the time cell only.

| List        | Columns (px)                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Critical    | Bed 56, Patient 190, Test 140, Result "**6.9** mmol/L H!" 130, Ref 110, Resulted 70, Clock 100, Action 120           |
| Medications | grouped by patient (bed, name, allergies); then Due 60, Drug + dose 260, Route 60, Freq 80, Last given 80, State 160 |
| Specimens   | one row per patient and draw: tests joined, priority (`lab_orders.priority`, exists), ordered, due                   |
| Handoff     | table: Bed/patient/code/allergy, Situation, To do, Pending; one 90 px row per patient                                |

## 4. Tasks (`routes/tasks.tsx`)

**Breaks the illusion:** the menu offers "Task list" and "Clinical worklists". This page reads only status "Approved" (76); in the same data it shows 3 doses and Worklists shows 16. It is named tasks but lists only drugs, with no room, frequency or due time.

**Target:** redirect `/tasks` to `/worklists?tab=medication` and drop the menu item. Closes S7.

## 5. Chart summary (`routes/patient.$mrn.tsx`, `chart/SummaryPage.tsx`)

**Breaks the illusion**

- Black toolbar (`chart/ChartToolbar.tsx:65`) repeats the rail and tabs: Return To, Home, Trackers, Chart, Orders. "Document" raises a toast (96).
- The allergy conflict appears four times: banner, medication card, safety card, tasks card.
- A pulsing alert sends the doctor to an admin screen, "Medical Dictionary → Safety Alerts" (`components/patient/SafetyAlertBanner.tsx:73-105`).
- "New and critical results" lists eight normal results.
- The stroke patient has an unlabelled red "🔴 Acute Ischaemic Stroke" button (`patient.$mrn.tsx:324-331`).

**Keep:** the patient banner, seven fixed tabs, three-column summary, sparklines with a reference band, per-block error states.

**Target.** Header stack 170 px: strip 24, top bar 48, banner 56, tabs 32 with Orders, Note, Sign (n), Print, More at the right end, spacer 10. Remove the breadcrumb and toolbar; chart search joins the tab row. Alert: one 28 px line, "Amoxicillin HELD: penicillin allergy (hives) · Review", with Review opening the decision here. Body: Problems / Medications (name, dose, route, frequency, **last given, next due**) · Vitals (last, 24 h range) / Results abnormal first, normals as "8 normal at 21:58" · Unacknowledged criticals / To do / Last note. Rows 24-28 px. Hide empty cards.

## 6. Results: labs and vitals

**Breaks the illusion**

- Labs (`chart/ResultsReview.tsx`): one latest value and a sparkline reading "falling (-1.2)". Clinicians read a grid of dates.
- Vitals (`chart/VitalsFlowsheet.tsx:73-104`): five large charts, 460 px, above the table people chart from.
- Imaging prints "SNOMED 399208008 · CPT 71046" under the exam (`chart/RadiologyView.tsx:49-51`), and "IMPRESSION" in green (79).

**Keep:** H/L/CRITICAL in words, sex-specific ranges, panel grouping, expandable reports, °C under °F.

**Target.** One grid for both, row 26 px. Labs: Test 180, Ref 100, Unit 70, then one 74 px column per collection, newest **left**, header "21 Dec / 21:58"; cell "7.6" or "**6.9 H!**". `buildAnalytes` already returns every point. Click a cell for the report, a name for the trend chart. Vitals: charts fold into one 90 px strip opened on demand.
Chemistry order as written on rounds: Na, K, Cl, CO₂, BUN, Cr, Glu, not alphabetical.

## 7. MAR (`chart/MarGrid.tsx`)

**Breaks the illusion**

- "Administered" as the order's status (103). A BID drug is _active_; a _dose_ is given.
- 105 px rows, mostly empty cells.
- Given cells lack dose and initials. No group for scheduled, PRN, infusion.

**Keep:** the clock grid with "now", held drugs first with the reason, "Not charted" distinguished from missed, home medications apart.

**Target.** Row 52 px. Left 300 px: "**Metoprolol** 25 mg PO BID" / "Last 17:04 · Next 05:04" (`givenTimes`, `nextDue`); verification shown only when absent. Cells 72 px: "17:04 SJ" with a tick, "Due 05:04" outlined, "HELD" red. Groups: Scheduled, PRN (last given and earliest next), Infusions, Held or stopped (`parseFrequency` supplies the kinds). Pin allergies above the grid.

## 8. Order list (`chart/OrderList.tsx`)

**Breaks the illusion:** a full "Place orders" card holding one button (`chart/ChartTabContent.tsx:85`). Finished labs bury active orders. No order can be stopped or changed here.

**Target.** Filter: **Active** · Completed · All. Groups: Medications, Laboratory, Imaging. Columns: Order + details 360, Status 130, Priority 70, Ordered 90, By 140, ⋯ 30 (modify, stop; `components/orders/ActiveOrders.tsx` has both). Fold labs ordered together: "Na, K, Cr, Glu, CBC · 21:34 · Final". Row 28 px.

## 9. Notes (`chart/NotesView.tsx`, `chart/NurseView.tsx`)

**Breaks the illusion:** the first thing under "Provider notes" is a purple "DIFFERENTIAL · DECISION SUPPORT, UNSIGNED" block, not a note (48-58). Nursing assessment is generated (S4).

**Target.** Two panes. List 320 px: time, type, author with role, status, 36 px rows, filter by type. Reader: title line, body at 70 characters, "Electronically signed by Robert Patel, MD, 21 Dec 19:34". New note button above the list.

---

## SAFETY

| #   | Finding                                                                                                                                                                                                                                                                                                 | Where                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| S1  | **"🟢 Stable" on sick patients.** Seen: severe sepsis (109-B), acute stroke (108-B), and 102-B with potassium 6.9 not acknowledged. The fallback reads the complaint, not the diagnosis; open critical results are ignored; a failed rule load is silent. Remove the word "Stable"                      | `lib/clinical-alert.ts:66-81`; `routes/nursing-board.tsx:503-507,790`                                              |
| S2  | **One alert hides the rest, in the wrong order.** 103-A (ACS, HR 118, BP 90/55, SpO₂ 90, RR 24) shows only "Fever". Fever outranks sepsis and STEMI. HR 145 or 105 °F is "critical" in the flag but only a warning in the alert. The physician board tests HR, BP and SpO₂ only, so the boards disagree | `clinical-alert.ts:50-65`; `physician-board.tsx:112,486`                                                           |
| S3  | **"Transfer to ICU" discharges the patient:** every disposition calls the discharge worker and frees the bed                                                                                                                                                                                            | `physician-board.tsx:1050-1100`                                                                                    |
| S4  | **Invented charting shown as fact**, hashed from the MRN: pain, Morse, skin, "18g … patent", saline rate, 8 h intake and output (even 2 h after admission), orientation. Consults "Active" and diet/activity in the Orders tab come from rules, not orders. "150/hr" lacks mL                           | `chart/NurseView.tsx:8-47,64-111`; `chart/OtherClinical.tsx:30-41`                                                 |
| S5  | **DNR invisible on the nursing board** (102-A is DNR). Unknown or combined values, such as "DNR/DNI", become "Full Code" and escape the code-status filter                                                                                                                                              | `nursing-board.tsx:89-95,387`                                                                                      |
| S6  | **"NKDA" when nothing is recorded**: physician board, order view, summary card; the banner correctly says "Not recorded". The banner also ignores the `allergies` table, which handoff merges in                                                                                                        | `lib/allergies.ts:52-57`; `physician-board.tsx:627,881`; `chart/AllergiesWidget.tsx:16-20`; `patient.$mrn.tsx:252` |
| S7  | **One-click "Administer"** with no allergy, frequency, room, due time, confirmation or open-alert check; includes discharged patients' orders                                                                                                                                                           | `tasks.tsx:57-60,92-107,184-190`                                                                                   |
| S8  | **Bulk "select every dose"** across patients, then "Mark given"; the window shows no allergies                                                                                                                                                                                                          | `MedicationWorklist.tsx:201-209,96-109`                                                                            |
| S9  | **Stopped drugs look active.** Stopping sets `stopped_at` and leaves "Administered"; the chart never reads `stopped_at` or `duration`, so the MAR keeps showing doses due                                                                                                                               | `chart/chart-context.tsx:168`; `chart/logic/mar.ts:124-144`; `lib/order-changes.ts:112`                            |
| S10 | **MAR and worklist disagree on first doses:** a verified order is due at 60 min on the worklist, only "Ordered" on the MAR                                                                                                                                                                              | `mar.ts:129`; `lib/worklists.ts:276-284`                                                                           |
| S11 | **Wrong author.** Every chart note is saved as "Sarah Jenkins, RN, BSN", whoever is signed in; no signing time is sent, yet every note displays "Signed" with a tick                                                                                                                                    | `chart/NotesView.tsx:29-35,133-136`                                                                                |
| S12 | **Order target chosen silently.** The first patient is selected on load with order entry open; if the selected patient leaves, the next becomes the target                                                                                                                                              | `physician-board.tsx:254,338-345`                                                                                  |
| S13 | **Safety alerts decide themselves** after 45 s, some by override; overriding offers a pre-written rationale and monitoring plan recorded as the doctor's                                                                                                                                                | `physician/PatientSafetyAlertQueue.tsx:73-90,197`; `lib/safety-alert-resolution.ts:14-27`                          |
| S14 | **Live updates replace the assigned bed** with `patients.room`, the value the loader avoids as stale                                                                                                                                                                                                    | `nursing-board.tsx:378,458`                                                                                        |
| S15 | **"Chief complaint" shows the diagnosis**                                                                                                                                                                                                                                                               | `physician-board.tsx:619-622`                                                                                      |
| S16 | **Diagnosis rewritten.** "Type 2 Diabetes Mellitus with Hyperglycemia" becomes "Hyperglycemic Crisis" on the problem list                                                                                                                                                                               | `lib/problem-list.ts:64-69`                                                                                        |
| S17 | **Vitals recomputed every 4 s** and stamped "now", though nobody took them. Show the last hourly reading with its time                                                                                                                                                                                  | `hooks/useVitals.ts:5`; `lib/vitals.ts:100-113`                                                                    |
| S18 | **Chart does not say a critical result awaits acknowledgement.** Potassium 6.9 is red, but absent from "Tasks due"                                                                                                                                                                                      | `chart/logic/tasks.ts:20-119`                                                                                      |
| S19 | **Order window hides the patient:** name only, no MRN, birth date or allergies, and it covers the banner                                                                                                                                                                                                | `components/patient/OrdersDialog.tsx:23`                                                                           |

## One pattern for all clinical screens

**Patient header** (extend `PatientBanner`; use on the physician board, order window and give-dose window), 56 px:
`FENWICK, Tobias  58 M  14 Mar 1968  MRN 100002 | ALLERGY Penicillin (hives) | Full Code | 101-B Internal Medicine | Community-Acquired Pneumonia | LOS 9 h`
Drop Facility, which is in the top bar. Red: allergy present or limited code. Amber: not recorded. Weight: NEW DATA.

**List row:** Bed, then "LAST, First" bold with "58 M · 100002" beneath, then content. 40 px on boards, 36 worklists, 26-28 chart tables. 13 px text, tabular numerals in the text font (mono only for identifiers), 1 px rule, no zebra. The stripe means a critical unresolved item only.

**Status words** (one map replacing `badges.tsx`, `mar.ts:28-39`, `worklists.ts:191`):

| Item         | Words                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------- |
| Drug order   | Pending verification · Verified · Dispensed · Active · Held · Stopped · Rejected · Cancelled |
| Dose         | Due · Overdue · Given · Held · Not charted                                                   |
| Lab, imaging | Ordered · Collected / In progress · Final · Cancelled                                        |
| Note         | Draft · Signed                                                                               |

Red badge only for Held, Overdue and Critical; Pending is amber text; the rest plain.

**Time:** the top-bar clock carries date and zone once, "21 Dec 2026 22:34 UTC". Cells: "21:58" today, "20 Dec 21:58" this year, full year for birth dates and old records. Durations: "LOS 2 d 4 h", "36 min late". Add `formatClinical()` beside `formatDateTime`; keep the long form for print.

**Vital limits:** use inpatient notification limits (for example, call for systolic below 90 or above 180, amber above 160) in `vitals.ts:141-169`, reviewed by a clinician.

## Twelve changes, ranked by realism for effort

| #   | Change                                                                                                                     | Effort |
| --- | -------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | Remove AI badge, emoji, ribbon, telemetry text, SQL hints; square the corners                                              | S      |
| 2   | One clinical time format, "LAST, First", "58 M", MRN without prefix                                                        | S      |
| 3   | One status word map; "Active" instead of "Administered"; no green pills                                                    | S      |
| 4   | Alert logic: no "Stable", all alerts worst first, coded diagnosis and criticals included, inpatient BP limits (S1, S2)     | S      |
| 5   | Nursing board: tiles into the title bar, vitals into columns, bed order, code, allergy, LOS, results, due                  | M      |
| 6   | Retire `/tasks` into Worklists (S7)                                                                                        | S      |
| 7   | Physician board: a click only selects; shared banner; no iframe; snapshot on the right; fix Transfer to ICU (S3, S12, S15) | M      |
| 8   | Chart header from 249 to 170 px; one-line alert with Review                                                                | M      |
| 9   | Remove generated nursing, intake/output, diet and consult blocks; "None charted" (S4)                                      | S      |
| 10  | Lab and vitals grids by date column                                                                                        | M      |
| 11  | MAR: 52 px rows, last/next, initials, groups, honours stops (S9, S10)                                                      | M      |
| 12  | Order list: active first, grouped, stop/modify; notes as list and reader with the real author (S11)                        | M      |

Fix S3, S5, S6 and S11 first whatever the redesign order: each is a few lines.
