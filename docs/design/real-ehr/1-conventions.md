# Real inpatient EHR conventions: yardstick for auditing SPEHR

**Evidence grades.** [P] = I read the primary document or shipped source code. [X] = seen only as a search excerpt; the page itself was blocked here, so open it before quoting. [G] = general knowledge, no source found; treat as a design judgement.

**Caveats.** NHS CUI rules are the most precise public standard, but were [withdrawn in 2019][cuiw]; use them as evidence, not compliance. Terra (Oracle Health/Cerner) and CPRS values are code defaults that sites override. Terra pixels assume its 14px base; CPRS pixels are design-time form sizes.

**SPEHR baseline** (4 screenshots, 1440x900): on the nursing board the first patient row starts at about y=535; rows are about 89px; 4 of 18 patients are visible.

## 1. Overall frame

| Convention                  | Exact form                                                                                                                                              | Source                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Bar heights                 | App bar 50px (72px with icons over labels); workspace tab 33px; page header 41px; grid header 35px                                                      | [Terra][tf], [clinical header][tcl] [P]   |
| Patient strip, then content | CPRS: menu, one 60px strip (identity, visit/provider, care team, flags, reminders, postings), then the page. An optional second strip is 41px           | [CPRS fFrame][cprs] [P]                   |
| Chart tabs                  | CPRS order: Cover Sheet, Problems, Meds, Orders, Notes, Consults, Surgery, D/C Summ, Labs, Reports. Tabs sit at the **bottom**, 27px high               | [CPRS fFrame][cprs] [P]                   |
| Two banner models           | Horizontal, full width, fixed ([CUI PAB-0009 to 0012][pat]) **or** a left patient column that stays put across activities ([Ottawa][ott]). Not both [G] | [P] / [X]                                 |
| Open patients               | Closable tab per open chart, "LAST, First"; activities are a second tab level inside it                                                                 | [G]                                       |
| Bottom                      | Status bar or pinned action bar (Sign, Close)                                                                                                           | CPRS has a status bar [P]; action bar [G] |

**Yardstick [G]:** at most 3 bars and 150px above clinical content on lists; at most 4 bars and 200px in a chart, including the environment strip. No repeated title, role or facility.

## 2. Patient header

- **Name:** `FENWICK, Tobias (Mr)`: family name in capitals, comma, given name, title in parentheses, no "Name" label, never truncated (PAB-0049 to 0053, [CUI banner][pat] [P]). US systems commonly show `Fenwick, Tobias` [G].
- **Order:** name, date of birth with age in parentheses, sex/gender, record number (PAB-0022, 0023, 0034 [P]). CPRS prints name, identifier, then `Mar 14,1968 (58)` ([source][cprs] [P]).
- **Suggested SPEHR line:** `FENWICK, Tobias   58 y   Male   DOB 03/14/1968   MRN 100002`. Units stay attached: `58 y`, never `71female`. MRN is digits; the label carries "MRN", not the value [G].
- **Labels:** quieter than values and no colon (PAB-0042, 0046 [P]).
- **Allergies:** four distinct states: Known allergies, No known allergies, Allergies not recorded, Allergies unavailable (PAB-0064 [P]). Show agent plus reaction. A Cerner guide also uses "Allergies Not Recorded" ([excerpt][pc] [X]).
- **Also in inpatient headers:** location, resuscitation status and isolation/organism alert ([PEI demographic bar][pei] [X]). Attending, dosing weight, admit date/LOS: [G].
- **Chief complaint** is not a header field in any source I read.
- **Safety rules:** reserved area on every single-patient screen ([NISTIR 7804-1][nist] [X]); banner absent on multi-patient screens (PAB-0015 [P]). Unknown data says "Not known", never "?" (PAB-0019 [P]). Deceased: changed background colour **and** pattern, plus "Died" and "Age at Death" (PAB-0055 to 0060 [P]).
- **Photo conflict:** CUI says no photo in the banner (PAB-0021 [P]); the 2024 [SAFER guide][saf] favours photos [X]. Omit photos; never use a generic person silhouette [G].

## 3. Patient lists and unit boards

- **First column is location** and the default sort (PAL-0650). Identity columns sit left and stay frozen (PAL-0610, 0620). Name, DOB and record number stack in **one** column in that order (PAL-0450). [CUI list][pal] [P]
- **Header:** whose list, location, current or last-updated time (PAL-0040 [P]).
- **Grid:** prominent row **and** column rules (PAL-0180, 0290), optional two-tone banding (0300), resizable columns (0200), filter always visible when on (0760) [P].
- **Identical names:** highlight plus warning symbol (PAL-0540). **Changed cell:** symbol plus tint (PAL-0880) [P].
- **Nurse columns [G]:** Bed, Patient, Code, Isolation, Fall/precautions, Diet, Vitals time, New orders, New results, Overdue meds, Tasks due, RN, Attending. Overdue-medication icons in patient lists are real ([UMC newsletter][umc] [X]).
- **Physician columns [G]:** Bed, Patient, Age/Sex, Problem, LOS, Code, New results, Critical, Unsigned orders, Note status, Expected discharge, Attending. A resident guide's printed list adds MRN, weight, allergies and admit date ([excerpt][sgmc] [X]).
- **Row height:** Terra grid cells compute to about 31px compact and 39px standard ([source][tcl] [P]). Target 28 to 40px, at least 15 patients at 1440x900 [G].
- **Signals:** 14 to 16px icons or counts in narrow columns; an empty cell means nothing pending, so no "Stable" badges [G].
- **Opening a chart:** click the row, not a button per row [G].

## 4. Results, flowsheet, I&O, MAR

**Results and flowsheets**

- Parameters are rows; times are columns. The date prints only when it changes: Terra's example shows `Dec 20, 2010 / 21:00`, then `22:00`, `23:59` with the date hidden, then `Dec 21, 2010 / 00:15` ([source][tcl] [P]).
- Terra's example runs oldest to newest, left to right; CUI timelines put the past left and draw a vertical "now" line, with a different background for the future (TLN-0160, 0170, [CUI timeline][tln] [P]). Newest-first is a site preference [G]; pick one everywhere.
- Rows group under collapsible section bars (TLN-0810, 0820 [P]).

| Flag             | Terra default ([source][tcl] [P])     | Others                                              |
| ---------------- | ------------------------------------- | --------------------------------------------------- |
| High             | `#b53203` orange-brown, normal weight | CPRS `H` [P]; Niagara orange ([tip sheet][nia] [X]) |
| Low              | `#0053e6` **blue**, normal weight     | CPRS `L` [P]; Niagara blue [X]                      |
| Critical         | `#c00` red, bold                      | CPRS `*` [P]; Niagara red [X]                       |
| Unverified       | `#78288c` purple                      |                                                     |
| Entered in error | Grey, struck through                  |                                                     |

CPRS prints the key under the grid: `"L" = Abnormal Low, "H" = Abnormal High, "*" = Critical Value` ([fLabs][cprs] [P]). OpenMRS uses pale orange cells with one arrow and red-tinted cells with two arrows for critical ([source][om] [P]). **Rule:** letter or symbol plus colour, touching the value: `93 L`, not `93 % L`. Units belong in the row label, not every cell [G].

- **I&O [G]:** Intake and Output sections, hourly columns, shift subtotals (e.g. 0700-1859), 24h total, net balance, all mL.

**MAR**

- Sections: Scheduled, Unscheduled, PRN, Continuous Infusions, Discontinued ([Munson][mun] [X]).
- Left column holds the full order; time columns hold dose events. Status bar counts Overdue, Due, As Required, Begun (MEDa-0016 [CUI MAR][mar] [P]).
- States: Next, Due, Overdue, Begun, Given, Given Early, Given Late. Example tolerance is 60 min either side, site-defined [P].
- Overdue: **white text on red** in the time cell (MEDa-0090 [P]); PEI also uses a red background ([excerpt][peimar] [X]).
- Held, cancelled and discontinued: grey background; current time column yellow ([Stony Brook][sb] [X]).
- Given shows time and initials, `Given 2104 SJ`; not given shows a reason [G].
- Colour is never the only cue (MEDa-0120 [P]). "Administered" describes a dose, not an order [G].

## 5. Orders and medication lines

- **CUI line:** `diltiazem – CALCICARD CR – modified-release tablet – DOSE 120 mg – oral – three times a day`; generic bold, brand capitals, spaced en dashes ([medication line][med] [P]).
- **US order sentence [G]:** `cefTRIAXone 1 g, IV piggyback, every 24 hours, first dose 12/21/2026 2300`. Bold name, then dose, route, frequency, start, PRN reason, indication. Commas, not middle dots.
- **Never** truncate a drug name, split number from unit, or wrap a drug name across lines ([CUI][med] [P]).
- **Numbers:** leading zero, no trailing zero, space before unit, comma from 1,000 ([CUI][med] [P]; zeros also [ISMP][ismp] [X]). `units` in full; `mcg` in US; `mL`; `daily`, never QD.
- **Tall man:** use the [FDA/ISMP list][tm]; excerpts confirm ALPRAZolam, LORazepam, clonazePAM, DULoxetine, FLUoxetine, PARoxetine, vinCRIStine, vinBLAStine [X]. From memory: hydrALAZINE, hydrOXYzine, cefTRIAXone, ceFAZolin, HYDROmorphone, metFORMIN, metroNIDAZOLE, buPROPion, busPIRone, predniSONE, prednisoLONE, DOPamine, DOBUTamine, NIFEdipine, niCARdipine, traMADol, glipiZIDE, glyBURIDE. **Verify each before use [G].**
- **CPRS orders grid:** Service, Order, Start/Stop, Provider, Nurse, Clerk, Chart, Status, Location. Unsigned orders are blue; changed this session, bold; flagged, red marker ([fOrders][cprs] [P]).
- **Statuses (CPRS) include:** active, pending, hold, scheduled, delayed, unreleased, partial results, complete, expired, discontinued, dc/edit, cancelled, flagged [P].
- **Actions (CPRS menu):** Change, Copy to New Order, Discontinue / Cancel, Hold, Release Hold, Renew, Flag, Verify, Chart Review, Sign Selected [P].
- **Order modes:** Standard; Verbal with Read Back; Phone with Read Back; Per Protocol, no cosign required ([McLaren][mcl], [Samaritan][sam] [X]).
- **Signing:** CPRS dialog "Sign Orders" lists orders under "The following orders will be signed -", controlled substances separately, then "Electronic Signature Code", Sign, Cancel [P].
- **Alerts:** clinicians override the vast majority of CPOE warnings ([PSNet][af] [X]); interrupt only for severe cases, name the trigger, require a reason.

## 6. Notes

- Dense list at left, reader at right. CPRS columns: Date, Title, Subject, Author, Location ([fNotes][cprs] [P]).
- Header: title, `Dec 21,2026@21:58`, author, visit, "Expected Cosigner" [P].
- CPRS views: Signed Notes (All), Signed Notes by Author, Uncosigned, Unsigned [P].
- States: In progress, Pended, Signed, Cosign needed, Cosigned/Attested, Addendum [G].
- Footer: `Electronically signed by Patel, Robert, MD on 12/21/2026 2158`. Later changes are addenda [G].
- Sections: SOAP, or HPI/Exam/Assessment and Plan by problem [G].

## 7. Typography, density, colour

| Item               | Value                                                                                              | Source                  |
| ------------------ | -------------------------------------------------------------------------------------------------- | ----------------------- |
| Base text          | 14px / 1.43 Helvetica/Arial (Terra)                                                                | [terra-base][tc] [P]    |
| Secondary          | 12.25px units and names; 11px result time                                                          | [Terra result][tcl] [P] |
| Lab grid row       | 15px at 12px type (CPRS default)                                                                   | [fLabs][cprs] [P]       |
| Corner radius      | Mostly 0 or 3px across Terra                                                                       | [P]                     |
| Monospace          | None in Terra or OpenMRS component styles; CPRS uses Courier New for note and lab report text only | [P]                     |
| Wide letterspacing | Effectively none (17 of about 1,280 stylesheets mention it, mostly 0.32px or less)                 | [P]                     |
| Emoji              | None in three Terra repos; one flag emoji in OpenMRS                                               | [P]                     |

- **Red** means critical, overdue, or severe allergy. **Yellow/amber** means due, caution or abnormal. **Purple** means unverified in Terra. **Green** on every completed item is excess [G].
- Panels are ruled boxes with a compact title bar (Terra); no gradients or decorative canvas (TLN-0050, 0060 [P]). No KPI tiles on working screens [G].
- Dense, well-organised displays improved retrieval speed and accuracy in a [diabetes dashboard study][dash] [X]. I found no direct high-versus-low-density trial.

## 8. Date and time

- 24-hour clock with leading zeros; never `24:00` ([CUI time][time] [P]).
- **UK:** `21-Dec-2026 22:34`, `DD-Mmm-YYYY` [P]. **US:** CPRS uses `mm/dd/yy hh:nn` and `mmm dd,yyyy` [P]; `12/21/2026 2234` without a colon is common [G].
- Drop the date for today and in grids after a date break; year may drop in lists, never in DOB or legal signature [G].
- **No "UTC".** Local time, unlabelled; seconds only in audit views [G]. No CPRS, CUI or Terra format I read carries a zone [P].
- Relative time supplements a clock, `2104 (1h 30m ago)` [G].

## 9. Vocabulary [G unless marked]

| Use                                       | Avoid                                 |
| ----------------------------------------- | ------------------------------------- |
| Sign, Pend, File, Accept                  | Submit, Save changes, Send to MAR     |
| Discontinue, Hold, Release Hold [P, CPRS] | Delete, Pause                         |
| Verify; Return/Clarify; Intervention      | Approve & Verify, Reject, auto-reject |
| Pending Verification, Active, Completed   | Approved, Dispatched                  |
| Acknowledge, Reviewed                     | Dismiss, Got it                       |
| Unsigned orders, Orders to sign           | Basket, cart                          |
| Inbox, Results to Review, Cosign          | Notifications feed                    |
| My Patients, Unit List, Census            | Workspace, Dashboard, Command center  |
| Advisory with named rule                  | AI Engines, Risk 90/100, smart        |
| Last refreshed 2234                       | Live, connected, auto-updating        |

## 10. Departmental work queues

Shared shape: queue tabs with counts, filter row, sortable dense grid, detail pane or verify window, priority first, item age visible [G].

- **Pharmacy [G columns]:** Priority (STAT/Now/Routine), Order time, Due, Patient, Unit/Bed, Order, Provider, Status, Pharmacist. Verify shows dose and due times ([excerpt][wil] [X]); add renal function, weight, allergies, interactions [G].
- **Lab [G]:** Accession, Patient, Test, Priority, Collected, Received, Status (Ordered, Collected, In Lab, In Process, Preliminary, Final, Corrected), TAT. Critical call logs who, when, read-back. Corrected reports keep the original ([42 CFR 493.1291][cfr] [X]).
- **Radiology:** Accession #, Modality, Status, Study Date, Arrive Time ([demo][pacs] [X]). Statuses: Arrived, Exam Done, Report Drafted, Signed ([veterinary-hospital RIS][ris] [X]); Scheduled, Preliminary, Final are also common [G]. STAT sorts top.
- **Beds/ADT:** Available, Occupied, Dirty, Cleaning, Blocked (reason required), Out of Service ([Northern Light][nl] [X]). Placement list: patient, from, service, level of care, isolation, sex, request age [G].
- **Scheduling [G]:** columns per provider or room, 15-minute rows; statuses Scheduled, Confirmed, Arrived, Roomed, Completed, No Show, Canceled.
- **Revenue cycle:** work queues for claim edits, charge review and follow-up are standard ([Iowa][iowa] [X]). Columns [G]: Account, Patient, Payer, Service dates, Edit/Denial code, Balance, Age, Owner; tabs Active/Deferred.

## 11. What not to copy

No vendor names, logos, icon sets, signature palettes or product names. Substitutes [G]:

| Avoid                             | Use                                |
| --------------------------------- | ---------------------------------- |
| Storyboard                        | Patient sidebar                    |
| In Basket                         | Inbox                              |
| Hyperspace, PowerChart            | Clinical desktop, Chart            |
| Brain                             | Shift worklist                     |
| SmartPhrase, dotphrase            | Text shortcut                      |
| BestPractice Advisory             | Clinical advisory                  |
| FirstNet, Willow, Beaker, Radiant | ED board, Pharmacy, Lab, Radiology |

**Simulation marking** is authentic. One hospital-system wiki lists a green banner for training and grey for production ([Atlas][atlas] [X]; the application may not be an EHR), and an ophthalmology EHR labels its sandbox top-left ([Eyefinity][eye] [X]). I found no public source for a specific Epic or Oracle colour.
**Use:** one 20 to 24px solid strip on every screen: `TRAINING ENVIRONMENT - SIMULATED PATIENTS, SYNTHETIC DATA`, normal letterspacing, one colour; repeat on printouts and sign-in. SPEHR's strip is already the right idea.

## Ranked: 20 tells of "not a real EHR"

Ranking and thresholds are my judgement [G].

| #   | Missing convention                     | Screenshot check                                                                                        |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | Density                                | Count patients at 1440x900: under 12 fails, 15+ passes                                                  |
| 2   | Content starts high                    | First data row y > 200px on a list fails                                                                |
| 3   | `LAST, First` names                    | Any "First Last" patient fails                                                                          |
| 4   | Local time                             | Search for "UTC": any hit fails                                                                         |
| 5   | No emoji                               | Any emoji fails                                                                                         |
| 6   | No AI/startup words                    | "AI Engines", "Live", "Risk 90/100" fail                                                                |
| 7   | Complete, constant patient header      | Name, age, sex, DOB, MRN, allergies, code status, bed, in the same order on every single-patient screen |
| 8   | Time-column flowsheet and MAR          | Times across, rows down; a card list fails                                                              |
| 9   | One chrome system                      | More than one dark bar besides the simulation strip, or role/facility printed twice, fails              |
| 10  | Ruled grid, not cards                  | Radius > 4px, shadows or gaps between data blocks fail                                                  |
| 11  | No KPI tiles on worklists              | Big number plus icon tile fails                                                                         |
| 12  | Flag beside value, high and low differ | `H`/`L` touches number; critical is a third style                                                       |
| 13  | Full order sentence                    | Dose, route, frequency on one untruncated line                                                          |
| 14  | Quiet normals                          | Coloured pills on over 20% of rows fail                                                                 |
| 15  | Role columns on the unit board         | New orders, overdue meds, code, isolation, RN all present                                               |
| 16  | One type family                        | Monospace outside report text, or letterspaced capitals, fail                                           |
| 17  | Clinical verbs                         | Sign/Pend/Discontinue/Verify; "Approve", "Submit", "basket" fail                                        |
| 18  | Author, time, state on every entry     | Note, result and dose each show who, when, status                                                       |
| 19  | Compressed dates                       | Same full date repeated down a column fails                                                             |
| 20  | Tall man and unit safety               | hydrALAZINE-type names, `units`, no `1.0 mg`                                                            |

[cuiw]: https://digital.nhs.uk/blog/transformation-blog/2019/why-we-are-withdrawing-the-nhs-common-user-interface
[tf]: https://github.com/cerner/terra-framework
[tcl]: https://github.com/cerner/terra-clinical
[tc]: https://github.com/cerner/terra-core/tree/main/packages/terra-base
[cprs]: https://github.com/WorldVistA/VistA/tree/master/Packages/Order%20Entry%20Results%20Reporting/CPRS/CPRS-Chart
[om]: https://github.com/openmrs/openmrs-esm-patient-chart
[pat]: https://github.com/pacharanero/nhs-cui/blob/main/docs/pdfs/patient-identification-and-information-entry-and-display/patben.pdf
[pal]: https://github.com/pacharanero/nhs-cui/blob/main/docs/pdfs/patient-identification-and-information-entry-and-display/patlistview.pdf
[time]: https://github.com/pacharanero/nhs-cui/blob/main/docs/pdfs/patient-identification-and-information-entry-and-display/timedisplay.pdf
[med]: https://github.com/pacharanero/nhs-cui/blob/main/docs/pdfs/medications-management/medline.pdf
[mar]: https://github.com/pacharanero/nhs-cui/blob/main/docs/pdfs/medications-management/drugadmin.pdf
[tln]: https://github.com/pacharanero/nhs-cui/blob/main/docs/pdfs/medications-management/timelineview.pdf
[ott]: https://ottawahospital.on.ca/wp-content/uploads/2020/11/How-to-Switch-between-Storyboard-and-Workspace-Header.pdf
[pc]: https://grdkwxlswhq00.cerner.com/content/Learning_Services/courses/barnctt/Lessons/Entries/2011/12/27_05_Navigation.html
[pei]: https://src.healthpei.ca/sites/src.healthpei.ca/files/CIS/CIS%20-%20Nurse%20Training%20Materials/Demographic_Bar.pdf
[peimar]: https://src.healthpei.ca/sites/src.healthpei.ca/files/CIS/CIS%20-%20Nurse%20Training%20Materials/Medication_Administration_Tasks_-_June_2023.pdf
[nist]: https://www.nist.gov/document/nistir7804-1werb100615pdf
[saf]: https://healthit.gov/wp-content/uploads/2025/01/Safer-Guide-6.-Patient-Identification-Final.pdf
[umc]: https://umc.edu/DIS-Newsletters/Newsletters/Articles/2019/April/inpatient_changes.html
[sgmc]: https://sgmc-resident-guide.netlify.app/survival-guide/1-guide-to-medicine-wards/
[nia]: https://www.niagarahealth.on.ca/files/his_tip_sheets/CaseManagementResultsReviewTipSheet.pdf
[mun]: https://www.munsonhealthcare.org/media/file/MAR%20Overview.pdf
[sb]: https://sbmedx.uhmc.sunysb.edu/CIT/pubs/Nursing/eMAR_Job_Aid_Nursing_Student.pdf
[ismp]: https://online.ecri.org/hubfs/ISMP/Resources/ISMP_Electronic_Guidelines.pdf
[tm]: https://online.ecri.org/hubfs/ISMP/Resources/ISMP_Look-Alike_Tallman_Letters.pdf
[mcl]: https://www.mclaren.org/Uploads/Public/Documents/Corporate/communication_types_060519.pdf
[sam]: https://samhealth.org/training-order-entry-for-contract-staff?type=pdf
[af]: https://psnet.ahrq.gov/primer/alert-fatigue
[dash]: https://pmc.ncbi.nlm.nih.gov/articles/PMC3185474
[wil]: https://brainscape.com/flashcards/rx100-willow-inpatient-fundamentals-chap-12958233/packs/21286500
[cfr]: https://www.govinfo.gov/content/pkg/CFR-2011-title42-vol5/pdf/CFR-2011-title42-vol5-sec493-1291.pdf
[pacs]: https://app.guideflow.com/v1/slide/1362140/2KP5w5MnROOKvT9CkWarUJPqWXCqduxepgqDS4sQ28Y/stream
[ris]: https://answers.uillinois.edu/117926
[nl]: https://hi.northernlighthealth.org/Flyers/Non-Providers/Hospital-Nurse/Cap-Mgmt/CapMan-Manual-Bed-Status-Changes.aspx
[iowa]: https://epicsupport.sites.uiowa.edu/epic-resources/charge-entryreviewcorrection
[atlas]: https://atlaswiki.partners.org/encyclopedia/atlas-environments
[eye]: https://help.eyefinity.com/eehr/GettingStarted/sandbox_difference.htm
