# Hospital use catalogue, wave 4: finance, coding, quality and population health

Every place in spehr's billing, coding, quality and population-health code where a coded list (ICD-10-CM, CPT, SNOMED CT, RxNorm) would drive behaviour in a real hospital EHR, written as orders the Auto Terminologist can author and the platform can wire. Live counts are read-only `SELECT`s on the spehr project on 2026-12-17/18. The data was being purged while I counted (patients 949 -> 939, invoices 941 -> 923, lab_orders and lab_results now empty), so counts are a snapshot; most use discharged patients and invoices, which outlive the 36-hour purge of non-admitted data. Root concepts are best guesses, not checked against UMLS. `wave4.json` holds the same rows.

**43 candidates: 23 STRONG, 12 WEAK, 8 SKIP.** 9 of the STRONG ones work on import: the published risk-adjustment set (a one-row data fix, no authoring), four care gaps and four cohort tiles on existing kinds. Six need a proposed kind: `risk_adjustment_line`, `imaging_cpt`, `charge_capture`, `charge_indication`, `principal_dx_exclusion` and `discharge_followup`.

Not repeated from waves 1-2: the HbA1c, statin-after-ACS, statin-after-stroke, AF anticoagulation, troponin and lactate care gaps, and the order sets.

## Ranked order list (STRONG only, best first)

| # | Set | Use | Ready on import | Live matches | Why this rank |
|---|-----|-----|-----------------|--------------|---------------|
| 1 | SPEHR Chronic Condition Risk Adjustment Diagnoses (existing published set): invoice risk-adjustment lines | risk_adjustment_line (PROPOSED) | yes | 923 invoices: 186 (20%) would carry 211 lines (E11.9 68, J44.9 53, I48.91 50, I50.9 28, E11.65 12) = +$12,660 subtotal, +$13,293 with tax. Only the 37 'issued' invoices are regenerated (balanced ones are skipped): 15 of them change, 18 lines, +$1,134. 38 admitted patients already carry a matching code, so their invoices get the lines at discharge. | Zero authoring: the set is published, bound, and holds the live codes; only the loader looks in the wrong place. |
| 2 | SPEHR Chronic Condition Risk Adjustment Diagnoses (existing published set): finance-board coverage-gap panel | risk_adjustment_line (PROPOSED; same row as rank 1) | no | 213 invoiced patients by code vs 63 by regex | Real consumer with a hardcoded regex that disagrees with the coded data by 3x. |
| 3 | SPEHR Nonspecific Principal Diagnosis Codes | principal_dx_exclusion (PROPOSED) | no | 732 of 923 invoices (79%) have an R-code principal diagnosis, 479 of them R69; 325 of those patients have a specific admission code on patients.icd10_codes and 238 a specific condition row | Largest coding defect in the data; one set, one reader. |
| 4 | SPEHR CT Abdomen and Pelvis (existing published set): contrast-aware CPT | imaging_cpt (PROPOSED) | no | 18 live CT A/P orders, all contrast; 45 billed 74176 lines (40 + 5); 15 patients with a 74177 procedure, 7 of them billed 74176 | Set already published and bound; the consumer picks the wrong member. |
| 5 | SPEHR Imaging Procedure CPT Codes | imaging_cpt (PROPOSED) | no | 104 orders billable today; 32 orders produce no charge line (echo 15, CTA chest 4, lumbar XR 4, CT neck 2, wrist 2, hip 2, Doppler 1, ankle 1, rib 1) | Real revenue leak and a hardcoded map in the invoice path. |
| 6 | SPEHR Billable Procedure CPT Codes | charge_capture (PROPOSED) | no | unbilled on invoiced patients: 99284 213, 87040 40, 80053 27, 93010 26, 71046 22 (34 minus 12 already billed), 70450 18 (28 minus 10), 74177 14, 72100 14, 73630 13 | Every invoiced ED patient misses the ED visit charge; codes are live. |
| 7 | SPEHR CT Head Medical Necessity Diagnoses ICD-10 | charge_indication (PROPOSED) | no | 29 CT head lines: 27 have a supporting code (I63.9 mostly), 2 would fail the edit | Live codes on both sides; fills a reason field the FHIR ChargeItem already carries. |
| 8 | SPEHR CT Abdomen Pelvis Medical Necessity Diagnoses ICD-10 | charge_indication (PROPOSED) | no | 40 CT A/P lines: 33 supported (K35.x, N10, K92.2, K40.x, C18.9, R10.x), 7 would fail | Live on both sides; same reader as rank 7. |
| 9 | SPEHR VTE Risk Conditions | care_gap | yes | 255 patients in the set (39 admitted); 232 with no anticoagulant order (34 admitted) | Biggest live quality gap, existing kind, partner set published. |
| 10 | SPEHR Systemic Antibacterial Agents | care_gap | yes | 21 sepsis patients (1 admitted): 20 with no antibacterial order; CAP 24 (6 admitted): 20 without (row on the CAP set, seeded) | Core sepsis measure; existing kind; partner published; real gap. |
| 11 | SPEHR Blood Culture Procedures | care_gap | yes | 47 blood cultures (10 admitted pts); sepsis 15 of 21 without; CAP 15 of 24 without | Existing kind now reads procedures; live codes; core measure. |
| 12 | SPEHR Antithrombotic Agents | care_gap | yes | 49 stroke patients (7 admitted): 26 with no antiplatelet or anticoagulant (0 admitted) | Core stroke measure, existing kind, partner published. |
| 13 | SPEHR Antiplatelet Agents (wave 1 set): ACS aspirin gap | care_gap | no | 50 ACS patients (8 admitted): 35 without (0 admitted) | Core AMI measure with a real gap. |
| 14 | Type 2 diabetes mellitus (existing published set) x SPEHR Statins: statin gap | care_gap | no | 83 diabetic patients (15 admitted): 67 without a statin (11 admitted) | Zero authoring; seed one row. |
| 15 | SPEHR ACE Inhibitors and ARBs (wave 1) x SPEHR Heart Failure (wave 1): HF RAAS gap | care_gap | no | 34 HF patients (6 admitted): 24 without (5 admitted) | Zero authoring once both wave 1 sets are published. |
| 16 | SPEHR HRRP Readmission Conditions | discharge_followup (PROPOSED) | no | J44.9 53, I50.9 28 on invoiced patients (J18.9 28 and I24.9 54 sit only on patients.icd10_codes) | Real consumer with a random rule, an existing pending request to adopt, live codes. |
| 17 | COPD (existing published set): COPD registry tile | cohort_tile | yes | 14 admitted (21 with patients.snomed_codes) | Zero authoring, live admitted count. |
| 18 | Type 2 diabetes mellitus (existing published set): diabetes registry tile | cohort_tile | yes | 15 admitted | Zero authoring, live. |
| 19 | SPEHR Ischemic Stroke (existing published set): stroke (STK) cohort tile | cohort_tile | yes | 7 admitted | Zero authoring, live. |
| 20 | SPEHR Atrial Fibrillation (existing published set): AF registry tile | cohort_tile | yes | 6 admitted | Zero authoring, live. |
| 21 | SPEHR Heart Failure (wave 1 order): HF registry tile | cohort_tile | no | 6 admitted | Live; set already ordered (wave 1). |
| 22 | SPEHR Malignant Neoplastic Disease (wave 1 order): cancer registry tile | cohort_tile | no | 11 admitted via conditions (15 with patients.snomed_codes) | Largest chronic admitted cohort after diabetes/COPD. |
| 23 | SPEHR HCC Risk-Adjustment Diagnoses (revision of the published set) | risk_adjustment_line (PROPOSED) | no | extra lines on invoices: I63.9 45, J44.1 13, C50.919 12, C18.9 12, C34.90 10, C61 5 (about +97 lines, +$6,100 with tax) | Live codes; extends a set with a real consumer. |

## Full catalogue

| Set | Vocab | Concept / roots (to verify) | Consumer, file:line | Replaces or enables | Live table: matches | Use kind | Verdict |
|-----|-------|-----------------------------|---------------------|---------------------|---------------------|----------|---------|
| SPEHR Chronic Condition Risk Adjustment Diagnoses (existing published set): invoice risk-adjustment lines | ICD-10-CM | Chronic HCC diagnoses (diabetes, COPD, AF, HF, CKD 3-4) that earn a risk-adjustment documentation line on the discharge invoice.<br>Roots: existing set, 8 codes: E11.22, E11.65, E11.9, I48.91, I50.9, J44.9, N18.30, N18.4 | Auto Admin — Invoice Risk-Adjustment Coding<br>`src/lib/auto-doc.server.ts:1417-1421 (loads custom_value_sets WHERE clinical_application='Billing') + :1523 matchBillingValueSets; src/lib/billing-pricing.ts:650-674 + :862-873 (one $60 'Diagnosis-Related Risk Adjustment' line per matched ICD-10)` | ENABLES the risk-adjustment lines that have never been written: 0 of 7,885 fhir_charge_items have code_system ICD-10. The dependency row is bound to this set by value_set_id, but the loader ignores dependencies and filters on clinical_application = 'Billing', which no published set has (this one is NULL). Per matched code: +1 ChargeItem (code = ICD-10, codeSystem 'ICD-10', category 'admin', $60), subtotal +$60, tax +$3, total +$63; the FHIR Invoice gains a lineItem; the finance-board Risk Adjustment Coverage Gaps panel drops the invoice. | conditions.icd10_code (patients.icd10_codes only when a patient has no ICD-10 condition row): 923 invoices: 186 (20%) would carry 211 lines (E11.9 68, J44.9 53, I48.91 50, I50.9 28, E11.65 12) = +$12,660 subtotal, +$13,293 with tax. Only the 37 'issued' invoices are regenerated (balanced ones are skipped): 15 of them change, 18 lines, +$1,134. 38 admitted patients already carry a matching code, so their invoices get the lines at discharge. | risk_adjustment_line (PROPOSED) | **STRONG**: Zero authoring: the set is published, bound, and holds the live codes; only the loader looks in the wrong place.<br>Needs: Either a one-row data fix (clinical_application = 'Billing' on the published set; the current loader then picks it up with no code change), or the proposed kind with auto-doc.server.ts loading by consumer via loadPublishedValueSetsForConsumer. Do not add the set under a name matching /charge\s*master/ (that slot is the charge master). |
| SPEHR Chronic Condition Risk Adjustment Diagnoses (existing published set): finance-board coverage-gap panel | ICD-10-CM | Same set, second consumer: which discharged patients count as 'chronic' on the Risk Adjustment Coverage Gaps panel.<br>Roots: existing set (8 codes) | Finance board: Risk Adjustment Coverage Gaps<br>`src/routes/finance-board.tsx:599 CHRONIC_RE = /diabet\|heart failure\|chf\|copd\|renal\|chronic kidney\|dialysis/i, tested at :646 against patients.diagnosis / chief_complaint` | REPLACES the regex on free text. patients.diagnosis is the ACUTE admitting diagnosis (e.g. 'Severe Sepsis'), so the regex misses most chronic patients: on invoiced patients it hits 63, the set hits 213 (37 both, 26 regex-only, 176 set-only). | conditions.icd10_code / patients.icd10_codes: 213 invoiced patients by code vs 63 by regex | risk_adjustment_line (PROPOSED; same row as rank 1) | **STRONG**: Real consumer with a hardcoded regex that disagrees with the coded data by 3x.<br>Needs: Code change in finance-board.tsx to read the set (same proposed kind or the same Billing loader) and conditions.icd10_code instead of patients.diagnosis. |
| SPEHR Nonspecific Principal Diagnosis Codes | ICD-10-CM | Symptom and ill-defined codes that a coder must not report as the principal diagnosis when a specific diagnosis exists (R69 illness unspecified, R50.9 fever, R06.00 dyspnoea, R11.2, R10.9, R07.9, R53.83, R52 ...).<br>Roots: R69 Illness, unspecified; R00-R99 Symptoms, signs and abnormal findings (chapter 18) as members, not a hierarchy root | Auto Admin — Invoice principal diagnosis<br>`src/lib/auto-doc.server.ts:1477-1486 (primary = earliest active condition with an ICD-10 code) -> fhir_invoices.primary_diagnosis_icd10` | NEW coding edit: skip codes in the set when choosing the principal diagnosis; fall back to the admission's specific code (patients.icd10_codes) or the next specific condition. | fhir_invoices.primary_diagnosis_icd10 (from conditions.icd10_code): 732 of 923 invoices (79%) have an R-code principal diagnosis, 479 of them R69; 325 of those patients have a specific admission code on patients.icd10_codes and 238 a specific condition row | principal_dx_exclusion (PROPOSED) | **STRONG**: Largest coding defect in the data; one set, one reader.<br>Needs: Proposed kind + reader in auto-doc.server.ts. Note patients.icd10_codes is an expansion (structural gap 4): pick its first code, not every code. |
| SPEHR CT Abdomen and Pelvis (existing published set): contrast-aware CPT | CPT | CT abdomen/pelvis without (74176), with (74177), without-then-with (74178) contrast.<br>Roots: existing set, 3 codes: 74176, 74177, 74178 | Auto Admin — Invoice Imaging Charges<br>`src/lib/billing-pricing.ts:545-559 resolveGovernedImagingCpt (always picks the code whose display says 'without contrast') + :579-588 IMAGING_PRICE_BY_CPT (no 74177 entry)` | FIXES the 74176 vs 74177 conflict: every CT A/P report says 'with intravenous and oral contrast' (18 of 18) and procedures carries 74177 for 15 patients, yet 45 invoice lines say 74176. Choosing by contrast changes those lines to 74177; with today's price map that drops each line from $640 to the $350 default unless 74177 is priced. | radiology_orders.snomed_code 169071000 + report_text; procedures.cpt_code: 18 live CT A/P orders, all contrast; 45 billed 74176 lines (40 + 5); 15 patients with a 74177 procedure, 7 of them billed 74176 | imaging_cpt (PROPOSED) | **STRONG**: Set already published and bound; the consumer picks the wrong member.<br>Needs: A contrast flag on the order (radiology_orders has none; the technique is only in report_text) and the code to choose by it; add 74177/74178 to IMAGING_PRICE_BY_CPT or carry prices on the use. |
| SPEHR Imaging Procedure CPT Codes | CPT | CPT for every exam the radiology board performs: X-ray (71046, 72100, 73110, 73502, 73560, 73610, 71100), US (76700, 93306 echo, 93970 venous duplex), CT (70450, 70490/70491, 71250, 71275 CTA chest, 74176-74178), MRI (70551, 72141, 72148).<br>Roots: members: the CPT codes above (one per exam/contrast state) | Auto Admin — Invoice Imaging Charges<br>`src/lib/billing-pricing.ts:473-519 (IMAGING_CPT_BY_SNOMED, 8 exams + IMAGING_CPT_BY_EXAM regex) + :528-576 (governed lookup, CT A/P only) + :822-840 (one CPT line per radiology_orders row; no hit = no charge)` | REPLACES the 8-exam literal map and the exam-name regex with a governed SNOMED->CPT table, and ENABLES charges for exams that bill nothing today: echo, CTA chest, CT neck, lumbar spine/wrist/hip/ankle/rib X-ray, venous Doppler (32 of 136 live orders, 24%). Also fixes 'MRI Spine' billing as cervical 72141 for lumbar patients (8 of 9 have M51/M54). | radiology_orders.snomed_code (136 rows, 16 exams); procedures.cpt_code: 104 orders billable today; 32 orders produce no charge line (echo 15, CTA chest 4, lumbar XR 4, CT neck 2, wrist 2, hip 2, Doppler 1, ankle 1, rib 1) | imaging_cpt (PROPOSED) | **STRONG**: Real revenue leak and a hardcoded map in the invoice path.<br>Needs: Proposed kind (SNOMED->CPT map on the use; the set holds the CPT codes) and prices; CatalogueOrder.vocabulary must allow 'CPT' (requirement-content already authors CPT). |
| SPEHR Billable Procedure CPT Codes | CPT | Procedures recorded in procedures.cpt_code that a hospital charges: ED E/M (99284/99285), ECG interpretation (93010), blood culture (87040), CMP (80053), plain films and CT not ordered through radiology.<br>Roots: members: 99283, 99284, 99285, 93010, 87040, 80053, 80048, 85025, 71046, 70450, 74177, 72100, 73630 | Auto Admin — Invoice charge capture<br>`src/lib/auto-doc.server.ts:1392-1433 (reads medication_orders, lab_orders, radiology_orders, conditions; never procedures) + src/lib/billing-pricing.ts:680-876 composeCharges` | NEW charge capture from procedures: one CPT line per procedure in the set, skipping a CPT already billed from radiology_orders (bundling/dedupe). | procedures.cpt_code (496 rows): unbilled on invoiced patients: 99284 213, 87040 40, 80053 27, 93010 26, 71046 22 (34 minus 12 already billed), 70450 18 (28 minus 10), 74177 14, 72100 14, 73630 13 | charge_capture (PROPOSED) | **STRONG**: Every invoiced ED patient misses the ED visit charge; codes are live.<br>Needs: Proposed kind + reader in generateInvoiceForPatient; prices on the use. |
| SPEHR CT Head Medical Necessity Diagnoses ICD-10 | ICD-10-CM | Diagnoses that support CT head (claim edit / ABN check): stroke and TIA, intracranial haemorrhage, head injury, syncope, fall, altered mental status, seizure, headache red flags.<br>Roots: I60-I69 Cerebrovascular diseases; S06 Intracranial injury; R55 Syncope; R41.0 Disorientation; R40 Somnolence/coma; G45 TIA; R56 Convulsions; W19 Fall | Auto Admin — Invoice claim edits<br>`src/lib/billing-pricing.ts:822-840 (imaging ChargeItem: reasonIcd10Code = radiology_orders.indication_icd10_code, NULL on every row) + :300-311 (urn:spehr:imaging-reason-icd10 extension)` | NEW: the CT head line (70450/70551) gets its linked diagnosis (reasonIcd10Code) from the patient's codes in the set, and a claim-edit flag when none match. Today every advanced-imaging line has no reason code. | conditions.icd10_code / patients.icd10_codes x fhir_charge_items 70450: 29 CT head lines: 27 have a supporting code (I63.9 mostly), 2 would fail the edit | charge_indication (PROPOSED) | **STRONG**: Live codes on both sides; fills a reason field the FHIR ChargeItem already carries.<br>Needs: Proposed kind + reader in composeCharges. Keep 'ICD-10' in the name: chooseVocabulary reads ' ct ' as CPT otherwise. |
| SPEHR CT Abdomen Pelvis Medical Necessity Diagnoses ICD-10 | ICD-10-CM | Diagnoses that support CT abdomen/pelvis: appendicitis, pyelonephritis/UTI, GI bleed, hernia, cholecystitis, bowel obstruction, abdominal pain, colorectal cancer, diverticulitis.<br>Roots: K35-K38 Appendix; N10 Acute pyelonephritis; K92 GI haemorrhage; K40-K46 Hernia; K80-K81 Gallbladder; R10 Abdominal pain; C18-C20 Colorectal cancer; K57 Diverticular disease | Auto Admin — Invoice claim edits<br>`src/lib/billing-pricing.ts:822-840 (imaging ChargeItem: reasonIcd10Code = radiology_orders.indication_icd10_code, NULL on every row) + :300-311 (urn:spehr:imaging-reason-icd10 extension)` | NEW: linked diagnosis on CT A/P lines (74176-74178) and a flag when none supports the study. | conditions.icd10_code / patients.icd10_codes x fhir_charge_items 74176: 40 CT A/P lines: 33 supported (K35.x, N10, K92.2, K40.x, C18.9, R10.x), 7 would fail | charge_indication (PROPOSED) | **STRONG**: Live on both sides; same reader as rank 7.<br>Needs: Same as rank 7. |
| SPEHR VTE Risk Conditions | SNOMED CT | Medical inpatients at high VTE risk (VTE-1 / STK-1 denominator, Padua-style): active cancer, heart failure, acute stroke, sepsis, acute COPD exacerbation, pneumonia, acute respiratory failure, hip fracture, chemotherapy.<br>Roots: 363346000 Malignant neoplastic disease; 84114007 Heart failure; 422504002 Ischemic stroke; 91302008 Sepsis; 195951007 Acute exacerbation of COPD; 385093006 Community acquired pneumonia; 65710008 Acute respiratory failure; 5913000 Fracture of neck of femur | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | NEW care gap: high-VTE-risk inpatient with no anticoagulant (prophylactic or treatment) ordered in 2 days. Expected set is the published 'Anticoagulants'. | conditions.snomed_code + patients.snomed_codes x medication_orders.rxnorm_code: 255 patients in the set (39 admitted); 232 with no anticoagulant order (34 admitted) | care_gap | **STRONG**: Biggest live quality gap, existing kind, partner set published.<br>Needs: members search plan (8 roots). Rule 16 (anticoagulant in acute stroke) may fire on the treatment-dose response; the message points to prophylactic dosing. |
| SPEHR Systemic Antibacterial Agents | RxNorm | Systemic antibacterials (beta-lactams, macrolides, fluoroquinolones, glycopeptides, aminoglycosides, metronidazole, tetracyclines). Care gap: sepsis with no antibiotic (SEP-1: broad-spectrum antibiotic within 3 h).<br>Roots: members: penicillins, cephalosporins, carbapenems, piperacillin-tazobactam, vancomycin, azithromycin, levofloxacin, ciprofloxacin, metronidazole, doxycycline, gentamicin, linezolid | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | NEW care gap on the published Sepsis Indicators set. Also the coded replacement for 'antibiotic' / 'vancomycin' name matching in the discharge completeness check (discharge-narrative.ts:422-427). | medication_orders.rxnorm_code (42 live antibacterial codes, mostly penicillins): 21 sepsis patients (1 admitted): 20 with no antibacterial order; CAP 24 (6 admitted): 20 without (row on the CAP set, seeded) | care_gap | **STRONG**: Core sepsis measure; existing kind; partner published; real gap.<br>Needs: members search plan; second row (CAP without antibiotic) seeded by migration on the published SPEHR Community Acquired Pneumonia set. |
| SPEHR Blood Culture Procedures | CPT | Blood culture collection (87040 bacterial blood culture; 87075/87076 anaerobic if present). Care gap: sepsis or CAP without blood cultures (SEP-1).<br>Roots: 87040 Culture, bacterial; blood, aerobic | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | NEW care gap; wave 2 rated this WEAK because nothing read procedures.cpt_code. care-gaps.ts now routes CPT sets to procedures (:95), so it works on import. | procedures.cpt_code 87040: 47 blood cultures (10 admitted pts); sepsis 15 of 21 without; CAP 15 of 24 without | care_gap | **STRONG**: Existing kind now reads procedures; live codes; core measure.<br>Needs: CatalogueOrder.vocabulary must allow 'CPT'; the name contains 'procedures', so chooseVocabulary already picks CPT. |
| SPEHR Antithrombotic Agents | RxNorm | Antiplatelets plus anticoagulants (STK-2: antithrombotic at discharge for ischaemic stroke).<br>Roots: members: aspirin, clopidogrel, ticagrelor, prasugrel, dipyridamole, cilostazol, apixaban, rivaroxaban, dabigatran, edoxaban, warfarin, heparin, enoxaparin | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | NEW care gap: ischaemic stroke with no antithrombotic. Row belongs to this set (SPEHR Ischemic Stroke already carries its statin gap row). | medication_orders.rxnorm_code: 49 stroke patients (7 admitted): 26 with no antiplatelet or anticoagulant (0 admitted) | care_gap | **STRONG**: Core stroke measure, existing kind, partner published.<br>Needs: members search plan. |
| SPEHR Antiplatelet Agents (wave 1 set): ACS aspirin gap | RxNorm | Aspirin and P2Y12 inhibitors. Care gap: acute coronary syndrome without antiplatelet (AMI: aspirin at arrival and discharge).<br>Roots: members: aspirin, clopidogrel, ticagrelor, prasugrel | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | Gives the wave 1 WEAK set a consumer. Also the coded form of requiredMeds ['aspirin'] in the discharge check (discharge-narrative.ts:411-415). | medication_orders.rxnorm_code (aspirin 1191, clopidogrel 236991): 50 ACS patients (8 admitted): 35 without (0 admitted) | care_gap | **STRONG**: Core AMI measure with a real gap.<br>Needs: SPEHR Acute Coronary Syndrome (wave 1 order) published too. |
| Type 2 diabetes mellitus (existing published set) x SPEHR Statins: statin gap | SNOMED CT + RxNorm | Diabetes aged 40-75 without a statin (HEDIS SPD).<br>Roots: existing 'Type 2 diabetes mellitus' (14 codes); wave 2 'SPEHR Statins' | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | NEW care gap owned by the published diabetes set (it carries no care_gap row; the HbA1c gap belongs to the HbA1c set). | conditions.snomed_code x medication_orders.rxnorm_code: 83 diabetic patients (15 admitted): 67 without a statin (11 admitted) | care_gap | **STRONG**: Zero authoring; seed one row.<br>Needs: Seed by migration; fires once SPEHR Statins (wave 2) is published. Age is not checked by care_gap. |
| SPEHR ACE Inhibitors and ARBs (wave 1) x SPEHR Heart Failure (wave 1): HF RAAS gap | RxNorm + SNOMED CT | Heart failure without ACE inhibitor / ARB / ARNI (HF core measure for LVSD).<br>Roots: wave 1 sets | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | NEW care gap; no authoring. | medication_orders.rxnorm_code (lisinopril 29046): 34 HF patients (6 admitted): 24 without (5 admitted) | care_gap | **STRONG**: Zero authoring once both wave 1 sets are published.<br>Needs: Seed by migration (the RAAS order already carries drug_pair rule 9). No LVEF in the data, so the gap cannot be limited to LVSD. |
| SPEHR HRRP Readmission Conditions | ICD-10-CM | CMS HRRP cohorts: AMI, heart failure, pneumonia, COPD, CABG, elective hip/knee arthroplasty.<br>Roots: I21 Acute myocardial infarction; I50 Heart failure; J18 Pneumonia, unspecified organism; J44 COPD; Z96.64 / Z96.65 hip/knee joint replacement | Discharge recall scheduling (ghost-discharge-worker)<br>`supabase/functions/ghost-discharge-worker/index.ts:139-160 maybeScheduleRecall (recall on Math.random() < recall_rate, default 0.3); request already filed by src/lib/admit-patient.ts:597-650 ('CMS Hospital Readmissions Reduction Program (HRRP) Conditions', awaiting_steward)` | NEW: HRRP discharges always get a follow-up appointment within 7 days (enhanced discharge planning) instead of a 30% coin toss; the open terminology request has no reader today. | conditions.icd10_code: J44.9 53, I50.9 28 on invoiced patients (J18.9 28 and I24.9 54 sit only on patients.icd10_codes) | discharge_followup (PROPOSED) | **STRONG**: Real consumer with a random rule, an existing pending request to adopt, live codes.<br>Needs: Proposed kind + reader; adopt the pending HRRP request instead of authoring a duplicate. Add J18.9/I21 matching against patients.icd10_codes (live-match check reads conditions only). |
| COPD (existing published set): COPD registry tile | SNOMED CT | COPD registry cohort of admitted patients.<br>Roots: existing 'COPD' (46 codes) | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile (today one tile: High-Acuity). | conditions.snomed_code (admitted): 14 admitted (21 with patients.snomed_codes) | cohort_tile | **STRONG**: Zero authoring, live admitted count.<br>Needs: One value_set_uses row by migration. |
| Type 2 diabetes mellitus (existing published set): diabetes registry tile | SNOMED CT | Diabetes registry cohort.<br>Roots: existing set (14 codes) | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 15 admitted | cohort_tile | **STRONG**: Zero authoring, live.<br>Needs: One row by migration. |
| SPEHR Ischemic Stroke (existing published set): stroke (STK) cohort tile | SNOMED CT | Stroke core-measure cohort.<br>Roots: existing set (6 codes) | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 7 admitted | cohort_tile | **STRONG**: Zero authoring, live.<br>Needs: One row by migration. |
| SPEHR Atrial Fibrillation (existing published set): AF registry tile | SNOMED CT | AF registry cohort (anticoagulation monitoring).<br>Roots: existing set (5 codes) | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 6 admitted | cohort_tile | **STRONG**: Zero authoring, live.<br>Needs: One row by migration. |
| SPEHR Heart Failure (wave 1 order): HF registry tile | SNOMED CT | Heart failure registry cohort (HF core measures, HRRP).<br>Roots: 84114007 Heart failure | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 6 admitted | cohort_tile | **STRONG**: Live; set already ordered (wave 1).<br>Needs: Seed after the wave 1 set is published (its catalogue order carries the chart chip). |
| SPEHR Malignant Neoplastic Disease (wave 1 order): cancer registry tile | SNOMED CT | Active cancer registry cohort.<br>Roots: 363346000 Malignant neoplastic disease | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 11 admitted via conditions (15 with patients.snomed_codes) | cohort_tile | **STRONG**: Largest chronic admitted cohort after diabetes/COPD.<br>Needs: Seed after the wave 1 set is published. |
| SPEHR HCC Risk-Adjustment Diagnoses (revision of the published set) | ICD-10-CM | Add the chronic HCC codes the patients actually carry: ischaemic stroke I63.9, cancers (C18.9, C34.90, C50.919, C61), COPD with exacerbation J44.1, diabetes with ketoacidosis E11.10/E11.11.<br>Roots: I63 Cerebral infarction; C18 / C34 / C50 / C61 malignant neoplasms; J44.1; E11.1 | Auto Admin — Invoice Risk-Adjustment Coding<br>`src/lib/auto-doc.server.ts:1417-1421 (loads custom_value_sets WHERE clinical_application='Billing') + :1523 matchBillingValueSets; src/lib/billing-pricing.ts:650-674 + :862-873 (one $60 'Diagnosis-Related Risk Adjustment' line per matched ICD-10)` | More risk-adjustment lines once rank 1 is wired. | conditions.icd10_code / patients.icd10_codes: extra lines on invoices: I63.9 45, J44.1 13, C50.919 12, C18.9 12, C34.90 10, C61 5 (about +97 lines, +$6,100 with tax) | risk_adjustment_line (PROPOSED) | **STRONG**: Live codes; extends a set with a real consumer.<br>Needs: Rank 1 first. Do NOT add acute codes (A41.9, R65.2x, I26.x, J96.x): patients.icd10_codes stores sibling expansions (structural gap 4) and every sibling would bill $60. |
| SPEHR Spine MRI Medical Necessity Diagnoses ICD-10 | ICD-10-CM | Back pain with radiculopathy, disc herniation, metastatic spine disease, cord compression.<br>Roots: M51; M54; C79.51; G95.2 | Auto Admin — Invoice claim edits<br>`src/lib/billing-pricing.ts:822-840 (imaging ChargeItem: reasonIcd10Code = radiology_orders.indication_icd10_code, NULL on every row) + :300-311 (urn:spehr:imaging-reason-icd10 extension)` | Linked diagnosis on MRI spine lines. | fhir_charge_items 72141 x patient ICD-10: 9 lines, 8 supported | charge_indication (PROPOSED) | **WEAK**: Small; fix the cervical/lumbar CPT first (rank 5). |
| SPEHR CT Chest Medical Necessity Diagnoses ICD-10 | ICD-10-CM | Lung cancer, pulmonary nodule, pneumonia complication, PE, post-op chest infection. | Auto Admin — Invoice claim edits<br>`src/lib/billing-pricing.ts:822-840 (imaging ChargeItem: reasonIcd10Code = radiology_orders.indication_icd10_code, NULL on every row) + :300-311 (urn:spehr:imaging-reason-icd10 extension)` | Linked diagnosis on CT chest lines. | fhir_charge_items 71250: 3 lines, 3 supported | charge_indication (PROPOSED) | **WEAK**: Would never fire. |
| SPEHR Evidence-Based Heart Failure Beta Blockers | RxNorm | Carvedilol, metoprolol succinate, bisoprolol (HF measure). | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | Care gap: HF without evidence-based beta blocker. | medication_orders.rxnorm_code: 0 orders of any member (only metoprolol tartrate, 3); gap would fire on 34 of 34 HF patients | care_gap | **WEAK**: The set itself matches nothing in the data; the gap is uninformative in the simulation. |
| SPEHR Systemic Corticosteroids: COPD exacerbation gap | RxNorm | Prednisone, methylprednisolone, hydrocortisone, dexamethasone (HEDIS PCE). | Care Gaps<br>`src/lib/care-gaps.ts:103 evaluateCareGaps + :239 loadCareGapsForMrn (orders from medication_orders / lab_orders / radiology_orders / procedures by the expected set's vocabulary, :88-96); fired by src/hooks/useCdsSuggestionsWatcher.ts:309-318 and the chart Preventive / Screening widget` | Care gap: COPD exacerbation without a systemic steroid. | medication_orders.rxnorm_code: 0 steroid orders; 36 AECOPD patients (7 admitted) all without | care_gap | **WEAK**: Set matches no live order. |
| SPEHR Chronic Kidney Disease (wave 1): CKD registry tile | SNOMED CT | CKD registry cohort. | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 0 admitted (18 discharged) | cohort_tile | **WEAK**: Tile would read 0 today. |
| Sepsis Indicators (existing published set): SEP-1 cohort tile | SNOMED CT | Sepsis cohort. | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 0 via conditions; 1 admitted via patients.snomed_codes | cohort_tile | **WEAK**: The tile reader ignores patients.snomed_codes, where sepsis lives (structural gap 6).<br>Needs: Make useCohortCounts read patients.snomed_codes first. |
| SPEHR Community Acquired Pneumonia (existing published set): pneumonia cohort tile | SNOMED CT | Pneumonia cohort. | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 0 via conditions; 6 admitted via patients.snomed_codes | cohort_tile | **WEAK**: Same reader gap as sepsis. |
| Hypertension (existing published set): hypertension registry tile | SNOMED CT | Hypertension cohort. | Cohort Counts Strip<br>`src/hooks/useCohortCounts.ts:132-151 (admitted patients x conditions.snomed_code, active; patients.snomed_codes NOT read); src/components/analytics/CohortCountsStrip.tsx:92` | NEW tile. | conditions.snomed_code (admitted): 44 of 85 admitted | cohort_tile | **WEAK**: Half of all inpatients: not a useful registry tile. |
| SPEHR Drug Charge Tiers | RxNorm | Drug price classes (IV antimicrobials, anticoagulants, insulin, oral generics) as sets instead of a regex. | Auto Admin — Invoice medication charges<br>`src/lib/billing-pricing.ts:63-132 (MED_PRICE_BY_RXNORM + MED_PRICE_BY_NAME regex) used at :745-764` | Replaces the name regex. | fhir_charge_items medication (1,824 lines): tiotropium 123 lines, anastrozole 22, alendronate 20, bicalutamide 13 and every penicillin artefact bill the $38 default | charge_class (PROPOSED) | **WEAK**: Pricing mostly works through the regex; value is cosmetic. Map bugs: 4815 is keyed as heparin but heparin is 5224 live, 9863 is keyed as ondansetron but is sodium chloride, furosemide is 4603 live not 3640. |
| SPEHR Inpatient Charge Master Codes | CPT | Hospital E/M (99221-99233), nursing/room revenue codes, pharmacy dispensing, venipuncture. | Auto Admin — Invoice charge master<br>`src/lib/auto-doc.server.ts:1506-1521 (first Billing set named /charge\s*master/, codes with internal_category) + billing-pricing.ts:603-643` | Real codes on RB-101, NC-220, MD-350, RX-601 and lab lines. | fhir_charge_items code_system internal (5,511 lines): every invoice has 4-5 internal-coded lines | charge_master (PROPOSED) | **WEAK**: Totals do not change; needs an internal_category attribute per code and UB-04 revenue codes, which UMLS does not carry. |
| SPEHR Heart Failure ICD-10 (and similar ICD-10 admission sets) | ICD-10-CM | ICD-10 targets for admission-diagnosis coding (HF I50.9, COPD J44.1, sepsis A41.9, pneumonia J18.9). | Admission Diagnosis Coding<br>`src/lib/diagnosis-value-set-map.ts:76-102 + :165-206; src/lib/admit-patient.ts:236-244, :466-505 (writes match.code into conditions.icd10_code)` | ICD-10 admission coding that lands in the right column. | conditions.icd10_code: 0 rows ever written by this path (coding_source 'admission-diagnosis-value-set-match') | coding_lookup | **WEAK**: Only the manual Admit modal runs it; simulated admissions bypass it. Fix the SNOMED-into-icd10_code bug first (structural gap 3). |
| Inpatient-Only Procedures (existing published set) | CPT | CMS inpatient-only CPT list. | Auto Admin — Isolation/Status Flags<br>`src/components/patient/ClinicalTriggersBanner.tsx:79 + :98-106 (procedures.cpt_code)` | Already wired. | procedures.cpt_code: 0 of 496 procedures | (none; read by name) | **WEAK**: Published and read, but no simulated patient has a surgery. |
| SPEHR Hospital-Acquired Conditions / PSI (CLABSI, CAUTI, pressure injury, falls with injury, post-op sepsis) | ICD-10-CM / SNOMED CT |  | (none) |  | T81.49XA 3, T84.53XA 4 pts (patients.icd10_codes only); no device, line or catheter data |  | **SKIP**: No present-on-admission flag, no device data, no consumer; the J95.82x/T80.5 hits are expansion artefacts. |
| SPEHR Reportable / Notifiable Conditions | SNOMED CT / ICD-10-CM |  | (none) |  | 0 |  | **SKIP**: No notifiable disease in the data and no public-health reporting path. |
| SPEHR Patient Education Topics by Diagnosis | SNOMED CT |  | (none) |  | n/a |  | **SKIP**: No education consumer: the discharge note's 'Patient Education' section is fixed text (discharge-narrative.ts:968-976) and the portal lives in another project. |
| FHIR Condition / Observation category mapping sets | SNOMED CT / LOINC |  | (none) |  | n/a |  | **SKIP**: Categories are fixed per source table (fhir-outbound-poll/index.ts:577-738); not a code-list decision. The real defect is structural gap 9. |
| SPEHR Allergy Category (medication / food / environment) | SNOMED CT |  | (none) |  | 5 substances, all medications |  | **SKIP**: inferAllergyCategory (fhir-bundle.ts:1826-1846) already classifies every live substance correctly. |
| SPEHR ED Throughput Measures |  |  | (none) |  | n/a |  | **SKIP**: Time-based (door-to-provider, LOS); no code list decides it. |
| SPEHR Blood Pressure Control (HEDIS CBP) | LOINC |  | (none) |  | 32 vitals rows |  | **SKIP**: Needs vitals thresholds, not a set; no consumer. |
| SPEHR Hemoglobin A1c Tests (wave 2) | LOINC |  | (none) |  | lab_orders and lab_results are empty right now (purge) |  | **SKIP**: Already ordered in wave 2; not repeated. |

## UseSpecs

Care gaps and cohort tiles use existing kinds. A care gap carried by a set that is being authored goes on that set's catalogue order; one on a published set (Type 2 diabetes mellitus, the CAP antibiotic gap) or on a set whose order already carries another use is seeded by migration, as `20261217110000_wave2_care_gaps_seed.sql` did. Cohort tiles on published sets are one `value_set_uses` row each (library name, no dependency row).

**SPEHR Chronic Condition Risk Adjustment Diagnoses (existing published set): invoice risk-adjustment lines**

```json
{
  "use_type": "risk_adjustment_line",
  "consumer": "Auto Admin — Invoice Risk-Adjustment Coding",
  "value_set_name": "Chronic Condition Risk-Adjustment Diagnoses",
  "config": {
    "unit_price": 60,
    "label": "Diagnosis-Related Risk Adjustment",
    "category": "admin",
    "order": 10
  }
}
```

**SPEHR Nonspecific Principal Diagnosis Codes**

```json
{
  "use_type": "principal_dx_exclusion",
  "consumer": "Auto Admin — Invoice principal diagnosis",
  "value_set_name": "SPEHR Nonspecific Principal Diagnosis Codes",
  "config": {
    "fallback": [
      "patients.icd10_codes",
      "conditions"
    ],
    "order": 10
  }
}
```

**SPEHR CT Abdomen and Pelvis (existing published set): contrast-aware CPT**

```json
{
  "use_type": "imaging_cpt",
  "consumer": "Auto Admin — Invoice Imaging Charges",
  "value_set_name": "CT Abdomen and Pelvis",
  "config": {
    "snomed_codes": [
      "169071000"
    ],
    "contrast": {
      "none": "74176",
      "with": "74177",
      "without_then_with": "74178"
    },
    "default": "74177",
    "advanced": true,
    "unit_price": {
      "74176": 640,
      "74177": 690,
      "74178": 760
    }
  }
}
```

**SPEHR Imaging Procedure CPT Codes**

```json
{
  "use_type": "imaging_cpt",
  "consumer": "Auto Admin — Invoice Imaging Charges",
  "value_set_name": "SPEHR Imaging Procedure CPT Codes",
  "config": {
    "map": {
      "40701008": "93306",
      "411251000119104": "71275",
      "169068008": "70491",
      "840361000": "72100",
      "713024005": "73110",
      "783628002": "73502",
      "1290459008": "73610",
      "1251531008": "71100",
      "431218003": "93970"
    },
    "advanced_prefixes": [
      "70",
      "71250",
      "71275",
      "72141",
      "72148",
      "74"
    ]
  }
}
```

**SPEHR Billable Procedure CPT Codes**

```json
{
  "use_type": "charge_capture",
  "consumer": "Auto Admin — Invoice charge capture",
  "value_set_name": "SPEHR Billable Procedure CPT Codes",
  "config": {
    "source": "procedures",
    "unit_price": {
      "99284": 420,
      "99285": 640,
      "93010": 95,
      "87040": 130,
      "80053": 95
    },
    "default_price": 150,
    "dedupe_against": [
      "imaging"
    ],
    "category": "consultation"
  }
}
```

**SPEHR CT Head Medical Necessity Diagnoses ICD-10**

```json
{
  "use_type": "charge_indication",
  "consumer": "Auto Admin — Invoice claim edits",
  "value_set_name": "SPEHR CT Head Medical Necessity Diagnoses ICD-10",
  "config": {
    "cpt_codes": [
      "70450",
      "70460",
      "70470",
      "70551"
    ],
    "on_missing": "flag",
    "message": "CT head without a supporting diagnosis (head injury, stroke/TIA, syncope, altered mental status, seizure)",
    "order": 10
  }
}
```

**SPEHR CT Abdomen Pelvis Medical Necessity Diagnoses ICD-10**

```json
{
  "use_type": "charge_indication",
  "consumer": "Auto Admin — Invoice claim edits",
  "value_set_name": "SPEHR CT Abdomen Pelvis Medical Necessity Diagnoses ICD-10",
  "config": {
    "cpt_codes": [
      "74176",
      "74177",
      "74178"
    ],
    "on_missing": "flag",
    "message": "CT abdomen/pelvis without a supporting abdominal diagnosis",
    "order": 20
  }
}
```

**SPEHR VTE Risk Conditions**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "SPEHR VTE Risk Conditions",
  "config": {
    "gap_key": "vte-prophylaxis",
    "message": "No VTE prophylaxis for a high-risk inpatient — start enoxaparin 40 mg daily or heparin 5,000 units every 8-12 h unless bleeding risk; else mechanical prophylaxis (VTE-1)",
    "severity": "HIGH",
    "condition_set": "SPEHR VTE Risk Conditions",
    "expected_set": "Anticoagulants",
    "lookback_days": 2,
    "rule_order": 60,
    "condition_scope": "active"
  }
}
```

**SPEHR Systemic Antibacterial Agents**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "SPEHR Systemic Antibacterial Agents",
  "config": {
    "gap_key": "antibiotic-sepsis",
    "message": "Suspected sepsis with no antibiotic ordered — give broad-spectrum IV antibiotics within 1 hour after blood cultures (SEP-1)",
    "severity": "HIGH",
    "condition_set": "Sepsis Indicators",
    "expected_set": "SPEHR Systemic Antibacterial Agents",
    "lookback_days": 2,
    "rule_order": 45,
    "condition_scope": "encounter"
  }
}
```

**SPEHR Blood Culture Procedures**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "SPEHR Blood Culture Procedures",
  "config": {
    "gap_key": "blood-culture-sepsis",
    "message": "Suspected sepsis with no blood cultures — draw two sets before the first antibiotic dose (SEP-1)",
    "severity": "HIGH",
    "condition_set": "Sepsis Indicators",
    "expected_set": "SPEHR Blood Culture Procedures",
    "lookback_days": 2,
    "rule_order": 44,
    "condition_scope": "encounter"
  }
}
```

**SPEHR Antithrombotic Agents**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "SPEHR Antithrombotic Agents",
  "config": {
    "gap_key": "antithrombotic-stroke",
    "message": "Ischaemic stroke without antithrombotic therapy — start aspirin (or anticoagulation for AF) once haemorrhage is excluded (STK-2)",
    "severity": "MODERATE",
    "condition_set": "SPEHR Ischemic Stroke",
    "expected_set": "SPEHR Antithrombotic Agents",
    "lookback_days": 365,
    "rule_order": 12
  }
}
```

**SPEHR Antiplatelet Agents (wave 1 set): ACS aspirin gap**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "SPEHR Antiplatelet Agents",
  "config": {
    "gap_key": "antiplatelet-acs",
    "message": "Acute coronary syndrome without antiplatelet therapy — give aspirin 162-325 mg now unless contraindicated (AMI core measure)",
    "severity": "HIGH",
    "condition_set": "SPEHR Acute Coronary Syndrome",
    "expected_set": "SPEHR Antiplatelet Agents",
    "lookback_days": 365,
    "rule_order": 13
  }
}
```

**Type 2 diabetes mellitus (existing published set) x SPEHR Statins: statin gap**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "Type 2 diabetes mellitus",
  "config": {
    "gap_key": "statin-diabetes",
    "message": "Diabetes without a statin — start moderate-intensity statin for age 40-75 unless contraindicated (HEDIS SPD)",
    "severity": "INFO",
    "condition_set": "Type 2 diabetes mellitus",
    "expected_set": "SPEHR Statins",
    "lookback_days": 365,
    "rule_order": 21
  }
}
```

**SPEHR ACE Inhibitors and ARBs (wave 1) x SPEHR Heart Failure (wave 1): HF RAAS gap**

```json
{
  "use_type": "care_gap",
  "consumer": "Care Gaps",
  "value_set_name": "SPEHR ACE Inhibitors and ARBs",
  "config": {
    "gap_key": "raas-heart-failure",
    "message": "Heart failure without an ACE inhibitor, ARB or ARNI — start one unless contraindicated (check potassium and creatinine)",
    "severity": "MODERATE",
    "condition_set": "SPEHR Heart Failure",
    "expected_set": "SPEHR ACE Inhibitors and ARBs",
    "lookback_days": 365,
    "rule_order": 22
  }
}
```

**SPEHR HRRP Readmission Conditions**

```json
{
  "use_type": "discharge_followup",
  "consumer": "Discharge recall scheduling",
  "value_set_name": "SPEHR HRRP Readmission Conditions",
  "config": {
    "follow_up_days": 7,
    "always_schedule": true,
    "label": "HRRP condition: 7-day follow-up",
    "order": 10
  }
}
```

**COPD (existing published set): COPD registry tile**

```json
{
  "use_type": "cohort_tile",
  "consumer": "Cohort Counts Strip",
  "value_set_name": "COPD",
  "config": {
    "tile_key": "copd-registry",
    "label": "COPD",
    "subtitle": "COPD value set",
    "description": "COPD and acute exacerbations on the problem list",
    "order": 20
  }
}
```

**Type 2 diabetes mellitus (existing published set): diabetes registry tile**

```json
{
  "use_type": "cohort_tile",
  "consumer": "Cohort Counts Strip",
  "value_set_name": "Type 2 diabetes mellitus",
  "config": {
    "tile_key": "diabetes-registry",
    "label": "Diabetes",
    "subtitle": "Type 2 diabetes mellitus value set",
    "description": "type 2 diabetes with or without complications",
    "order": 30
  }
}
```

**SPEHR Ischemic Stroke (existing published set): stroke (STK) cohort tile**

```json
{
  "use_type": "cohort_tile",
  "consumer": "Cohort Counts Strip",
  "value_set_name": "SPEHR Ischemic Stroke",
  "config": {
    "tile_key": "stroke-cohort",
    "label": "Stroke",
    "subtitle": "SPEHR Ischemic Stroke value set",
    "description": "acute ischaemic stroke (STK measures)",
    "order": 40
  }
}
```

**SPEHR Atrial Fibrillation (existing published set): AF registry tile**

```json
{
  "use_type": "cohort_tile",
  "consumer": "Cohort Counts Strip",
  "value_set_name": "SPEHR Atrial Fibrillation",
  "config": {
    "tile_key": "af-registry",
    "label": "AF",
    "subtitle": "SPEHR Atrial Fibrillation value set",
    "description": "atrial fibrillation, paroxysmal or persistent",
    "order": 50
  }
}
```

**SPEHR Heart Failure (wave 1 order): HF registry tile**

```json
{
  "use_type": "cohort_tile",
  "consumer": "Cohort Counts Strip",
  "value_set_name": "SPEHR Heart Failure",
  "config": {
    "tile_key": "hf-registry",
    "label": "Heart Failure",
    "subtitle": "SPEHR Heart Failure value set",
    "description": "heart failure of any type",
    "order": 60
  }
}
```

**SPEHR Malignant Neoplastic Disease (wave 1 order): cancer registry tile**

```json
{
  "use_type": "cohort_tile",
  "consumer": "Cohort Counts Strip",
  "value_set_name": "SPEHR Malignant Neoplastic Disease",
  "config": {
    "tile_key": "cancer-registry",
    "label": "Oncology",
    "subtitle": "SPEHR Malignant Neoplastic Disease value set",
    "description": "breast, colon, lung, prostate and other active cancers",
    "order": 70
  }
}
```

## Proposed new use kinds

| Kind | Consumer | Config | What it does |
|------|----------|--------|--------------|
| `risk_adjustment_line` | Auto Admin — Invoice Risk-Adjustment Coding (`auto-doc.server.ts:1417-1529`, `billing-pricing.ts:862-873`) | `unit_price`, `label`, `category`, `order` | Loads the set by consumer (not `clinical_application = 'Billing'`) and adds one line per matched ICD-10. The interim fix is data only: tag the published set Billing. |
| `imaging_cpt` | Auto Admin — Invoice Imaging Charges (`billing-pricing.ts:473-588`) | `map` (SNOMED exam -> CPT), `contrast` choice, `advanced`, `unit_price` | Replaces `IMAGING_CPT_BY_SNOMED`, the exam regex and `GOVERNED_IMAGING_VALUE_SET_BY_SNOMED`; picks the contrast member. |
| `charge_capture` | Auto Admin — Invoice charge capture (`generateInvoiceForPatient`) | `source` (procedures), `unit_price` per code, `default_price`, `dedupe_against`, `category` | Bills procedures whose CPT is in the set, once. |
| `charge_indication` | Auto Admin — Invoice claim edits (`composeCharges` imaging lines) | `cpt_codes`, `on_missing` (flag), `message`, `order` | Fills `reasonIcd10Code` from the patient's codes in the set; flags lines with none. |
| `principal_dx_exclusion` | Auto Admin — Invoice principal diagnosis (`auto-doc.server.ts:1477-1486`) | `fallback`, `order` | Skips codes in the set when choosing the principal diagnosis. |
| `discharge_followup` | Discharge recall scheduling (`ghost-discharge-worker/index.ts:139-160`) | `follow_up_days`, `always_schedule`, `label` | Always books a follow-up for diagnoses in the set. |
| `charge_class`, `charge_master` (WEAK) | invoice medication pricing / charge master | price tier; internal_category map | Cosmetic until prices or codes need governing. |

## Structural gaps

1. **Risk adjustment is wired to a field nobody sets.** `auto-doc.server.ts:1417-1421` loads `custom_value_sets` with `clinical_application = 'Billing'`; no published set has it (all 28 are NULL), so `billingMatches` and `chargeMaster` are always empty. The dependency 'Chronic Condition Risk-Adjustment Diagnoses' is bound by `value_set_id` to the published 'SPEHR Chronic Condition Risk Adjustment Diagnoses', but the loader never reads dependencies. 0 of 7,885 charge items are ICD-10. Wiring it: on today's 923 invoices, 186 would carry 211 lines (+$12,660, +$13,293 with 5% tax); only the 37 issued invoices are ever regenerated (balanced ones are skipped), so 15 invoices change (+$1,134), and future discharges pick it up (38 admitted patients already carry a matching code). Side effect that already happens: every discharge with an unmatched ICD-10 code (I10, R69, E78.5 ...) merges seed codes into the 'Billing Coverage Gaps' terminology request (`auto-doc.server.ts:1547-1635`).
2. **The principal diagnosis is the earliest condition, which is usually a symptom.** `auto-doc.server.ts:1477-1486` picks the earliest active condition with an ICD-10 code. 732 of 923 invoices (79%) have an R-code principal diagnosis, 479 of them R69 'Illness, unspecified'. The acute admitting code (I24.9, A41.9, J18.9 ...) is on `patients.icd10_codes`, which billing only reads when the patient has no ICD-10 condition row at all.
3. **Admission coding writes SNOMED codes into `conditions.icd10_code`.** The five `coding_lookup` rules target SNOMED codes (385093006, 422504002, 38341003, 55822004, 49436004), and `writeAdmissionDiagnosisValueSetMatch` (`admit-patient.ts:466-505`) stores `match.code` as `icd10_code` with no `snomed_code`. Unseen so far (0 such rows; only the manual Admit modal runs it), but the first manual admission would put a SNOMED code on the invoice and into the Billing Coverage Gaps request.
4. **`patients.icd10_codes` is a value-set expansion, not the patient's diagnoses.** Every PE patient carries 10 I26.x codes, every heat patient T67.1 plus three 7th-character variants, every sepsis patient A41.9, R65.2, R65.20 and R65.21. Any per-code consumer (risk adjustment, HCC, claim edits) that reads it bills each sibling. Use its first code, or move admission codes to `conditions` with one code each.
5. **CT abdomen/pelvis bills 74176 for contrast studies.** `resolveGovernedImagingCpt` (`billing-pricing.ts:545-559`) always picks the 'without contrast' member. All 18 live CT A/P reports describe IV and oral contrast, procedures records 74177 for 15 patients, and 45 lines say 74176. `IMAGING_PRICE_BY_CPT` has no 74177, so a straight code fix would cut each line from $640 to the $350 default.
6. **A quarter of imaging orders bill nothing.** `lookupImagingCpt` knows 8 SNOMED exams plus a name regex; echo, CTA chest, CT neck, lumbar/wrist/hip/ankle/rib X-ray and venous Doppler (32 of 136 live orders) produce no charge line. 'MRI Spine' matches `/mri.*(spine|cervical)/` and bills cervical 72141 although 8 of 9 patients have lumbar disease.
7. **Procedures are never billed.** `generateInvoiceForPatient` does not read `procedures`. On invoiced patients: ED visit 99284 x213, blood culture x40, CMP x27, ECG x26, plus imaging recorded only as procedures (71046 x22, 70450 x18, 74177 x14, 72100 x14, 73630 x13).
8. **No imaging line has a linked diagnosis.** `radiology_orders.indication_icd10_code` is NULL on every row (wave 2 gap 4), so every `reasonIcd10Code` on the 303 CPT lines is empty and no medical-necessity edit can run.
9. **The finance-board 'chronic' test is a regex on the acute diagnosis.** `CHRONIC_RE` (`finance-board.tsx:599`) runs on `patients.diagnosis`, the admitting diagnosis. It finds 63 invoiced patients; the risk-adjustment codes find 213.
10. **Cohort tiles ignore `patients.snomed_codes`.** `useCohortCounts.ts:146-151` counts only active `conditions.snomed_code`. The existing High-Acuity tile reads 7 admitted patients where `patients.snomed_codes` holds 19; sepsis and pneumonia tiles would read 0 and 6 missing. The safety engine, care gaps and order sets all read `patients.snomed_codes` already.
11. **FHIR outbound marks every Condition as an encounter diagnosis.** `fhir-outbound-poll/index.ts:730-738` hardcodes `encounter-diagnosis`, while about half the rows are `problem-list-item` in `conditions.category` (chronic HTN, diabetes, COPD). Not a value-set issue: map the column.
12. **Quality checks at discharge are regexes.** `HIGH_ACUITY_RULES` (`discharge-narrative.ts:405-433`) keys four measures off the chief-complaint text and looks for drug and lab NAMES ('antibiotic', 'lactic'). The care-gap rows above (sepsis antibiotic and cultures, ACS antiplatelet, stroke antithrombotic) are the coded version; reading `loadCareGapsForMrn` there would retire the regex.
13. **HRRP request has no reader.** Admissions file 'CMS Hospital Readmissions Reduction Program (HRRP) Conditions' (`admit-patient.ts:597-650`, `auto-doc.server.ts:152-200`), awaiting steward since 2026-12-03, but nothing would read the set; follow-up recalls are a 30% coin toss (`ghost-discharge-worker/index.ts:149`).
14. **Price-map keys disagree with live RxNorm codes.** `MED_PRICE_BY_RXNORM` keys heparin as 4815 (live 5224), furosemide as 3640 (live 4603) and labels 9863 (sodium chloride) 'Ondansetron'. The name regex rescues heparin and furosemide; tiotropium (123 lines) and several oral oncology drugs fall to the $38 default.
15. **Two published sets have nothing to match.** 'Inpatient-Only Procedures' (0 of 496 procedures) and 'Specialist Consult Triggers' / 'Isolation Precaution Diagnoses' dependencies have no published set at all.
16. **The catalogue type cannot hold ICD-10 or CPT orders.** `CatalogueOrder.vocabulary` (`use-catalogue.ts:72`) allows SNOMED CT, RxNorm and LOINC only, and `lookupModeOf` sends everything else 'by_name', where `chooseVocabulary` (`requirement-content.ts:148-164`) infers the vocabulary from the name. 'CT' in a name means CPT, so an ICD-10 indication set must say 'ICD-10' in its name.

## Not verified

- Root concepts, ICD-10 ranges and CPT members are best guesses; none checked against UMLS, VSAC or the CMS HCC/MCE tables. HCC membership of the revision codes (rank 23) assumes CMS-HCC V28.
- Counts moved while I worked (purge): risk-adjustment lines read 227 on 940 invoices, then 211 on 923. Lab-based checks could not be counted at all: `lab_orders` and `lab_results` were empty.
- Care-gap counts are per patient across all orders, not per admission, and treat every non-rejected order as active.
- Prices on the proposed uses (74177 $690, 99284 $420, ...) are placeholders; the simulation has no fee schedule.
- I did not run the platform's live-match check; matches are my own SELECTs on the columns `liveMatchColumns` names.
- Wave 3 was in progress on another branch I could not see; a nursing/ADT overlap (isolation precautions) is possible.
