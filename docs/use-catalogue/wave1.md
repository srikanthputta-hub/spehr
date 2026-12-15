# Hospital use catalogue, wave 1: clinical safety and patient chart

Every place in spehr's clinical-safety and patient-chart code where a coded list would drive behaviour in a real hospital EHR, as orders the Auto Terminologist can author and the platform can wire through `value_set_uses`. Live counts come from read-only `SELECT`s on the spehr project on 2026-12-15. Root concepts are best guesses and still need checking against UMLS. `wave1.json` holds the same rows in machine-readable form.

**33 candidates: 14 STRONG, 14 WEAK, 5 SKIP.** Of the STRONG ones, 9 work as soon as they are imported (existing use kind). The rest have a real consumer and live co-occurrences, but they need one new use kind first.

## Ranked order list (STRONG only, best first)

| # | Set | Use | Ready on import | Live matches | Why this rank |
|---|-----|-----|-----------------|--------------|---------------|
| 1 | SPEHR Heart Failure | chart_chip | yes | 23 condition rows (22 pts, medical-history/problem-list; 7 admitted) + 7 pts via patients.snomed_codes | Live codes, chip consumer works on import; a draft packet 'heart-failure-b1a5bd5f' already exists: advance it with this use instead of authoring a duplicate. |
| 2 | SPEHR Chronic Kidney Disease | chart_chip | yes | 18 condition rows (17 pts; 5 admitted) | Live codes, chip works on import, and it is the condition partner for the renal-dosing and nephrotoxic-drug checks. Draft 'chronic-kidney-disease-3aef3f7e' exists: advance it. |
| 3 | SPEHR Fall Risk Conditions | chart_chip | yes | ~29 condition rows: fall 9, osteoporosis 10, confusional state 5, syncope 3, hip fracture 1, right hemiparesis 1 (13 admitted-patient matches) + 23 pts via patients.snomed_codes (syncope, hip fracture) | Most concrete nursing-safety win: a real fall-risk signal on every chart, from 6 member roots that all have live codes. |
| 4 | SPEHR Ischemic Stroke (existing published set) | condition_alert | yes | 46 encounter-diagnosis rows (46 pts; 6 admitted) | Highest-volume acute diagnosis in the data; no authoring. Overlaps rule 3 (High Acuity holds 422504002), so a patient gets two alerts for one code. |
| 5 | SPEHR Malignant Neoplastic Disease | chart_chip | yes | 44 condition rows (breast 14, prostate 10, colon 10, lung 10; 8 admitted pts) + 18 pts via patients.snomed_codes | Largest unchipped chronic group. Name chosen so the derived search term hits the root directly. Rule expansion is big; check it stays within RULE_MAX 5000 or use members. |
| 6 | Confusional state (existing published set) | condition_alert | yes | 5 encounter-diagnosis rows, 5 admitted patients | Published set already holds the live code; packet confusional-state-68a64f73 is 'imported', so packet_link_use can wire it with no authoring. |
| 7 | SPEHR Hyperglycemic Crisis | condition_alert | yes | 3 encounter-diagnosis rows (3 admitted) + 19 pts via patients.snomed_codes (4 admitted) | Real pathway trigger with live admitted matches; also gives the nursing-board DKA pill a coded basis. |
| 8 | SPEHR Asthma | chart_chip | yes | 9 condition rows + 10 pts via patients.snomed_codes (12 exacerbation codes); 4 admitted | Live codes and a working consumer; one-root rule (derived search term 'asthma' needs no registry entry). |
| 9 | Fall (existing published set) | chart_chip | yes | 9 condition rows (9 pts, all encounter-diagnosis) | Zero authoring. Superseded by SPEHR Fall Risk Conditions; bind it only if that set will take more than one cycle. |
| 10 | SPEHR QT Prolonging Drugs | drug_pair_alert (PROPOSED) | no: drug_pair_alert kind (generalise Rule 2) + SEARCH_PLAN_REGISTRY members entry. | 72 orders, 67 pts (ondansetron 26225/203148: 34, azithromycin 1298839: 38); 1 pt with two different QT drugs | Biggest live drug class without any coded check; the one co-occurring patient is a real hit. |
| 11 | SPEHR ACE Inhibitors and ARBs | drug_pair_alert (PROPOSED) | no: drug_pair_alert kind. One-root rules from two SNOMED class substances (no registry entry if the name search hits; else members). | 230 orders, 230 pts (lisinopril 29046: 227); 4 pts also on potassium chloride; 1 pt with K+ >= 5.5 in lab_results | Most-ordered drug in the data and 4 real co-occurring pairs. |
| 12 | SPEHR Potassium Supplements and Potassium-Sparing Diuretics | drug_pair_alert (PROPOSED) | no: drug_pair_alert kind + SEARCH_PLAN_REGISTRY members entry. | 4 orders (potassium chloride 8591), 4 pts, all 4 also on lisinopril | Small but every live order is a hit. |
| 13 | SPEHR Renally Cleared Drugs Requiring Dose Adjustment | drug_condition_alert (PROPOSED) | no: drug_condition_alert kind (or drug_lab_alert on creatinine) + SEARCH_PLAN_REGISTRY members entry. | 108 orders, 88 pts; 2 pts with CKD; 1 with creatinine >= 2.0 | Renal dosing is the most common pharmacist intervention in hospitals; drug side has wide live coverage. |
| 14 | SPEHR Nephrotoxic Drugs | drug_condition_alert (PROPOSED) | no: drug_condition_alert kind + SEARCH_PLAN_REGISTRY members entry. | vancomycin 10 orders + NSAIDs 53; 2 pts with a nephrotoxin and CKD; 3 with creatinine >= 2.0 | Live co-occurrence on real CKD patients; classic hospital safety rule absent today. |

## Full catalogue

| Set | Vocab | Concept / roots (to verify) | Consumer, file:line | Replaces or enables | Live table: matches | Use kind | Verdict |
|-----|-------|-----------------------------|---------------------|---------------------|---------------------|----------|---------|
| SPEHR Heart Failure | SNOMED CT | Heart failure (any type), for a chronic-condition chip; later the partner set for NSAID / fluid drug-disease checks.<br>Roots: 84114007 Heart failure (disorder) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. No chip exists for HF today; it is the 3rd most common chronic problem in the data. | conditions.snomed_code (+ patients.snomed_codes for chips): 23 condition rows (22 pts, medical-history/problem-list; 7 admitted) + 7 pts via patients.snomed_codes | chart_chip | **STRONG**: Live codes, chip consumer works on import; a draft packet 'heart-failure-b1a5bd5f' already exists: advance it with this use instead of authoring a duplicate. |
| SPEHR Chronic Kidney Disease | SNOMED CT | Chronic kidney disease, all stages. Chart chip now; condition partner for nephrotoxic and renal-dosing checks later.<br>Roots: 709044004 Chronic kidney disease (disorder) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. Also the coded replacement for the 'renal failure\|aki\|egfr<30' text regex in src/lib/contraindications.ts:47 once drug_condition_alert exists. | conditions.snomed_code (+ patients.snomed_codes for chips): 18 condition rows (17 pts; 5 admitted) | chart_chip | **STRONG**: Live codes, chip works on import, and it is the condition partner for the renal-dosing and nephrotoxic-drug checks. Draft 'chronic-kidney-disease-3aef3f7e' exists: advance it. |
| SPEHR Asthma | SNOMED CT | Asthma including acute exacerbation. Chip now; condition partner for the beta-blocker contraindication later.<br>Roots: 195967001 Asthma (disorder) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. Coded replacement for /asthma\|reactive airway\|bronchospasm/ in src/lib/contraindications.ts:32. | conditions.snomed_code (+ patients.snomed_codes for chips): 9 condition rows + 10 pts via patients.snomed_codes (12 exacerbation codes); 4 admitted | chart_chip | **STRONG**: Live codes and a working consumer; one-root rule (derived search term 'asthma' needs no registry entry). |
| SPEHR Malignant Neoplastic Disease | SNOMED CT | Active cancer (any site): chart chip; VTE and neutropenic-sepsis risk context.<br>Roots: 363346000 Malignant neoplastic disease (disorder) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. Supersedes three draft packets (malignant neoplasm of breast / colon / lung) that would each be a separate set. | conditions.snomed_code (+ patients.snomed_codes for chips): 44 condition rows (breast 14, prostate 10, colon 10, lung 10; 8 admitted pts) + 18 pts via patients.snomed_codes | chart_chip | **STRONG**: Largest unchipped chronic group. Name chosen so the derived search term hits the root directly. Rule expansion is big; check it stays within RULE_MAX 5000 or use members. |
| SPEHR Fall Risk Conditions | SNOMED CT | Conditions that put an inpatient at fall risk: a fall, hip/femur fracture, syncope, acute confusion/delirium, osteoporosis, hemiparesis.<br>Roots: 1912002 Fall (event); 271594007 Syncope (disorder); 286933003 Confusional state (disorder); 64859006 Osteoporosis (disorder); 5913000 Fracture of neck of femur (disorder); 50582007 Hemiplegia (disorder) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes); later src/routes/patient.$mrn.tsx:2076-2088 (Morse score is a hash of the MRN: this set could set Fall Risk = High from real data)` | NEW chip. Today fall risk on the chart is a deterministic hash of the MRN, not data. | conditions.snomed_code (+ patients.snomed_codes for chips): ~29 condition rows: fall 9, osteoporosis 10, confusional state 5, syncope 3, hip fracture 1, right hemiparesis 1 (13 admitted-patient matches) + 23 pts via patients.snomed_codes (syncope, hip fracture) | chart_chip | **STRONG**: Most concrete nursing-safety win: a real fall-risk signal on every chart, from 6 member roots that all have live codes.<br>Needs: SEARCH_PLAN_REGISTRY entry (shape: members) in supabase/functions/_shared/requirement-content.ts:205; the derived term 'fall risk conditions' is filtered as a 'risk' non-root. |
| Fall (existing published set) | SNOMED CT | Bind the already-published, currently unbound 'Fall' set (230 codes) instead of letting it be retired.<br>Roots: 1912002 Fall (event) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. Interim option: no authoring, only a dependency row + use row (its packet fall-c932aafa is 'imported', so packet_link_use accepts it). | conditions.snomed_code (+ patients.snomed_codes for chips): 9 condition rows (9 pts, all encounter-diagnosis) | chart_chip | **STRONG**: Zero authoring. Superseded by SPEHR Fall Risk Conditions; bind it only if that set will take more than one cycle. |
| Confusional state (existing published set) | SNOMED CT | Acute confusion / delirium as a current encounter diagnosis: delirium screen, sedative review, fall precautions.<br>Roots: 286933003 Confusional state (disorder); 2776000 Delirium (disorder) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:649-694 fireConditionAlerts + :715-741 runConditionRules (admitted patients, conditions category=encounter-diagnosis, clinical_status=active); rules from supabase/functions/_shared/safety-alerts-matching.ts evaluateConditionAlertsFromUses` | NEW alert (rule 6). Today nothing reacts to a coded confusional state. | conditions.snomed_code (encounter-diagnosis, active, admitted): 5 encounter-diagnosis rows, 5 admitted patients | condition_alert | **STRONG**: Published set already holds the live code; packet confusional-state-68a64f73 is 'imported', so packet_link_use can wire it with no authoring. |
| SPEHR Ischemic Stroke (existing published set) | SNOMED CT | Confirmed acute ischaemic stroke as encounter diagnosis should activate the stroke pathway, not only the generic high-acuity alert.<br>Roots: 422504002 Ischemic stroke (disorder) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:649-694 fireConditionAlerts + :715-741 runConditionRules (admitted patients, conditions category=encounter-diagnosis, clinical_status=active); rules from supabase/functions/_shared/safety-alerts-matching.ts evaluateConditionAlertsFromUses` | Rule 5 today fires only on two signs (Slurred speech, Weakness of face muscles); the diagnosis itself only raises the generic rule 3. | conditions.snomed_code (encounter-diagnosis, active, admitted): 46 encounter-diagnosis rows (46 pts; 6 admitted) | condition_alert | **STRONG**: Highest-volume acute diagnosis in the data; no authoring. Overlaps rule 3 (High Acuity holds 422504002), so a patient gets two alerts for one code.<br>Needs: Bind to consumer 'Safety Alerts Engine' (new dependency row). Its packet req-ischemic-stroke-2f041ffe is 'bound', not 'imported', so packet_link_use refuses it: insert the uses row directly or re-open the packet. |
| SPEHR Hyperglycemic Crisis | SNOMED CT | Diabetic ketoacidosis and hyperosmolar hyperglycaemic state: insulin-infusion protocol, hourly glucose, potassium before insulin.<br>Roots: 420422005 Ketoacidosis due to diabetes mellitus (disorder); 237598005 Hyperglycemic disorder (disorder); 368051000119109 Hyperglycemic crisis due to type 2 diabetes (live code; verify) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:649-694 fireConditionAlerts + :715-741 runConditionRules (admitted patients, conditions category=encounter-diagnosis, clinical_status=active); rules from supabase/functions/_shared/safety-alerts-matching.ts evaluateConditionAlertsFromUses; secondary: src/routes/nursing-board.tsx:79-85 and src/routes/lab-board.tsx:72 match the text 'dka', which no diagnosis in the data contains` | NEW alert (rule 7). Replaces the keyword match d.includes('dka') (nursing-board.tsx:83), which never fires: the data says 'Hyperglycemic Crisis (Type 2 Diabetes)' (19 pts). | conditions.snomed_code (encounter-diagnosis); patients.snomed_codes: 3 encounter-diagnosis rows (3 admitted) + 19 pts via patients.snomed_codes (4 admitted) | condition_alert | **STRONG**: Real pathway trigger with live admitted matches; also gives the nursing-board DKA pill a coded basis.<br>Needs: SEARCH_PLAN_REGISTRY entry (members: 'Diabetic ketoacidosis', 'Hyperosmolar hyperglycemic state', 'Hyperglycemic crisis'). Note: 237598005 as a root is broad; prefer listing it as a member, not a rule. |
| SPEHR QT Prolonging Drugs | RxNorm | Drugs with known risk of QT prolongation / torsades (CredibleMeds 'known risk' core): ondansetron, azithromycin, erythromycin, levofloxacin, haloperidol, droperidol, methadone, amiodarone, sotalol, citalopram, escitalopram.<br>Roots: members (SNOMED substances crosswalked to RxNorm IN/PIN): ondansetron, azithromycin, haloperidol, methadone, amiodarone, levofloxacin, sotalol, citalopram | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:547-600 (Rule 2, reads vs.get("Anticoagulants")/vs.get("NSAIDs") by hardcoded name) + supabase/functions/_shared/safety-alerts-matching.ts:278 findBleedingConflict; src/lib/contraindications.ts:19-70 (CONTRAINDICATIONS regex table) + src/components/physician/CdsHookAlert.tsx:36-68 (static rules unless a clinical_application=CDS set name-matches the drug, contraindications.ts:105-173) (QT rule at :64-69)` | The regex /ondansetron\|haloperidol\|methadone\|azithromycin/ x /long qt\|qtc prolong\|torsade/ (contraindications.ts:65-66), which matches 0 conditions: no QT diagnosis is ever coded. A QT x QT drug pair is what actually occurs. | medication_orders.rxnorm_code: 72 orders, 67 pts (ondansetron 26225/203148: 34, azithromycin 1298839: 38); 1 pt with two different QT drugs | drug_pair_alert (PROPOSED) | **STRONG**: Biggest live drug class without any coded check; the one co-occurring patient is a real hit.<br>Needs: drug_pair_alert kind (generalise Rule 2) + SEARCH_PLAN_REGISTRY members entry. |
| SPEHR ACE Inhibitors and ARBs | RxNorm | Renin-angiotensin blockers (ACE inhibitors, angiotensin II receptor blockers): hyperkalaemia risk with potassium / K-sparing agents, AKI risk.<br>Roots: 41549009 Angiotensin-converting enzyme inhibitor (substance); 96308008 Angiotensin II receptor antagonist (substance) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:547-600 (Rule 2, reads vs.get("Anticoagulants")/vs.get("NSAIDs") by hardcoded name) + supabase/functions/_shared/safety-alerts-matching.ts:278 findBleedingConflict; contraindications.ts:38-44 (ACEi x hyperkalaemia text)` | Regex /lisinopril\|enalapril\|ramipril\|captopril\|ace inhibitor/ x /hyperkal(a)emia/ text: 0 hyperkalaemia conditions in the data, so it never fires. | medication_orders.rxnorm_code: 230 orders, 230 pts (lisinopril 29046: 227); 4 pts also on potassium chloride; 1 pt with K+ >= 5.5 in lab_results | drug_pair_alert (PROPOSED) | **STRONG**: Most-ordered drug in the data and 4 real co-occurring pairs.<br>Needs: drug_pair_alert kind. One-root rules from two SNOMED class substances (no registry entry if the name search hits; else members). |
| SPEHR Potassium Supplements and Potassium-Sparing Diuretics | RxNorm | Partner set for the RAAS hyperkalaemia rule: potassium chloride/citrate/bicarbonate, spironolactone, eplerenone, amiloride, triamterene.<br>Roots: 8631001 Potassium chloride (substance); 387078006 Spironolactone (substance); 407010008 Eplerenone (substance); 87395005 Amiloride (substance); 45518007 Triamterene (substance) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:547-600 (Rule 2, reads vs.get("Anticoagulants")/vs.get("NSAIDs") by hardcoded name) + supabase/functions/_shared/safety-alerts-matching.ts:278 findBleedingConflict` | Partner of SPEHR ACE Inhibitors and ARBs (same rule). | medication_orders.rxnorm_code: 4 orders (potassium chloride 8591), 4 pts, all 4 also on lisinopril | drug_pair_alert (PROPOSED) | **STRONG**: Small but every live order is a hit.<br>Needs: drug_pair_alert kind + SEARCH_PLAN_REGISTRY members entry. |
| SPEHR Nephrotoxic Drugs | RxNorm | Drugs that injure the kidney and need avoiding or monitoring in CKD/AKI: vancomycin, aminoglycosides (gentamicin, tobramycin, amikacin), NSAIDs, amphotericin B, IV acyclovir, colistin/polymyxin B, calcineurin inhibitors.<br>Roots: members: vancomycin, gentamicin, tobramycin, amikacin, amphotericin B, acyclovir, polymyxin B, colistin, tacrolimus, cyclosporine (NSAIDs come from the existing NSAIDs set) | CPOE Drug-Disease Check<br>`src/lib/contraindications.ts:19-70 (CONTRAINDICATIONS regex table) + src/components/physician/CdsHookAlert.tsx:36-68 (static rules unless a clinical_application=CDS set name-matches the drug, contraindications.ts:105-173)` | NEW drug-disease check (nothing today). Partner condition set: SPEHR Chronic Kidney Disease. | medication_orders.rxnorm_code x conditions.snomed_code: vancomycin 10 orders + NSAIDs 53; 2 pts with a nephrotoxin and CKD; 3 with creatinine >= 2.0 | drug_condition_alert (PROPOSED) | **STRONG**: Live co-occurrence on real CKD patients; classic hospital safety rule absent today.<br>Needs: drug_condition_alert kind + SEARCH_PLAN_REGISTRY members entry. |
| SPEHR Renally Cleared Drugs Requiring Dose Adjustment | RxNorm | Drugs whose dose must be adjusted (or avoided) when creatinine clearance is low: enoxaparin, apixaban, rivaroxaban, dabigatran, vancomycin, cefepime, piperacillin-tazobactam, levofloxacin, gabapentin, metformin.<br>Roots: members: enoxaparin, apixaban, rivaroxaban, dabigatran, vancomycin, cefepime, piperacillin, tazobactam, levofloxacin, gabapentin, metformin | CPOE Drug-Disease Check<br>`src/lib/contraindications.ts:19-70 (CONTRAINDICATIONS regex table) + src/components/physician/CdsHookAlert.tsx:36-68 (static rules unless a clinical_application=CDS set name-matches the drug, contraindications.ts:105-173) (metformin rule at :45-51)` | Regex /metformin/ x /acute kidney injury\|aki\|egfr<30\|renal failure/ (contraindications.ts:46-47): no metformin orders exist, so it never fires; enoxaparin/vancomycin/cefepime in CKD have no check. | medication_orders.rxnorm_code x conditions.snomed_code (later lab_results 2160-0): 108 orders, 88 pts; 2 pts with CKD; 1 with creatinine >= 2.0 | drug_condition_alert (PROPOSED) | **STRONG**: Renal dosing is the most common pharmacist intervention in hospitals; drug side has wide live coverage.<br>Needs: drug_condition_alert kind (or drug_lab_alert on creatinine) + SEARCH_PLAN_REGISTRY members entry. |
| SPEHR Acute Coronary Syndrome | SNOMED CT | ACS (unstable angina, NSTEMI, STEMI, AMI): triggers the ACS order set; basis for the nursing-board Cath Lab pill.<br>Roots: 394659003 Acute coronary syndrome (disorder); 57054005 Acute myocardial infarction (disorder) | CDS Order Sets<br>`src/hooks/useCdsSuggestionsWatcher.ts:43-87 + src/lib/cds-order-sets.ts:79-99 (ACS_CODES fed only by 'Chest pain' findings today); secondary src/routes/nursing-board.tsx:82 ('stemi' keyword: 0 of 74 ACS patients match)` | A use row for 'Acute Coronary Syndrome Presentations' (acs, findings_only=false) is already seeded but has no dependency and no set. This fills it. | conditions.snomed_code (read); patients.snomed_codes (where the codes are): 0 condition rows; 74 pts via patients.snomed_codes (7 admitted) | order_set_trigger | **WEAK**: Live codes exist only in patients.snomed_codes. The consumer reads conditions.snomed_code (and NLP stream A, but every nlp_audit_logs row is 'pending'), and authoring's live-match check (liveMatchColumns, requirement-content.ts:174) does not count patients.snomed_codes either, so the set would be flagged inert.<br>Needs: Make useCdsSuggestionsWatcher (and liveMatchColumns) also read patients.snomed_codes; then STRONG. |
| SPEHR Febrile Neutropenia | SNOMED CT | Neutropenic fever: time-critical antibiotics; triggers the infection-workup order set.<br>Roots: 409089005 Febrile neutropenia (disorder) | CDS Order Sets<br>`src/hooks/useCdsSuggestionsWatcher.ts:43-87; src/lib/cds-order-sets.ts:100-113` | NEW trigger for the existing infection-workup order set. | patients.snomed_codes: 0 condition rows; 22 pts via patients.snomed_codes (4 admitted) | order_set_trigger | **WEAK**: Live codes exist only in patients.snomed_codes. The consumer reads conditions.snomed_code (and NLP stream A, but every nlp_audit_logs row is 'pending'), and authoring's live-match check (liveMatchColumns, requirement-content.ts:174) does not count patients.snomed_codes either, so the set would be flagged inert.<br>Needs: Same patients.snomed_codes read as ACS. |
| SPEHR Acute Pulmonary Embolism | SNOMED CT | Acute PE: anticoagulation / CTPA pathway alert.<br>Roots: 59282003 Pulmonary embolism (disorder) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:649-694 fireConditionAlerts + :715-741 runConditionRules (admitted patients, conditions category=encounter-diagnosis, clinical_status=active); rules from supabase/functions/_shared/safety-alerts-matching.ts evaluateConditionAlertsFromUses` | NEW alert. 59282003 is already in High Acuity ED Presentations (rule 3). | patients.snomed_codes: 0 condition rows; 13 pts via patients.snomed_codes (0 admitted) | condition_alert | **WEAK**: Live codes exist only in patients.snomed_codes. The consumer reads conditions.snomed_code (and NLP stream A, but every nlp_audit_logs row is 'pending'), and authoring's live-match check (liveMatchColumns, requirement-content.ts:174) does not count patients.snomed_codes either, so the set would be flagged inert. Partly covered by rule 3 already. |
| SPEHR Sepsis | SNOMED CT | Sepsis and its descendants (severe sepsis, organ-dysfunction sepsis) to widen the 6-code 'Sepsis Indicators'.<br>Roots: 91302008 Sepsis (disorder) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:649-694 fireConditionAlerts + :715-741 runConditionRules (admitted patients, conditions category=encounter-diagnosis, clinical_status=active); rules from supabase/functions/_shared/safety-alerts-matching.ts evaluateConditionAlertsFromUses; src/hooks/useCdsSuggestionsWatcher.ts (sepsis-bundle)` | Would be a second set (set_order 2) under rule4-sepsis and the sepsis-bundle trigger. | conditions.snomed_code; patients.snomed_codes: 2 condition rows (both 91302008, already in Sepsis Indicators); 10 extra severe-sepsis codes on 19 pts only in patients.snomed_codes | condition_alert | **WEAK**: Adds no live match the consumer can see today (the extra codes are only in patients.snomed_codes). |
| SPEHR Gastrointestinal Hemorrhage | SNOMED CT | Active GI bleeding: contraindication partner for anticoagulants and NSAIDs.<br>Roots: 74474003 Gastrointestinal hemorrhage (disorder) | CPOE Drug-Disease Check<br>`src/lib/contraindications.ts:19-70 (CONTRAINDICATIONS regex table) + src/components/physician/CdsHookAlert.tsx:36-68 (static rules unless a clinical_application=CDS set name-matches the drug, contraindications.ts:105-173) (rules at :20-28 and :52-57)` | Text regexes /upper gi bleed\|gastric bleed\|.../ and /active bleed\|intracranial h(a)emorrhage\|.../ in contraindications.ts. | patients.snomed_codes: 0 condition rows; 12 pts via patients.snomed_codes; 0 patients with an anticoagulant or NSAID order and a bleed | drug_condition_alert (PROPOSED) | **WEAK**: No co-occurrence and no conditions rows.<br>Needs: drug_condition_alert kind + patients.snomed_codes read. |
| SPEHR Opioid Overdose | SNOMED CT | Opioid overdose / poisoning: naloxone at bedside, opioid stewardship.<br>Roots: 1149222004 Overdose of opioid analgesic (disorder) (live code; verify) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. | patients.snomed_codes: 20 pts via patients.snomed_codes (0 admitted); 0 condition rows | chart_chip | **WEAK**: Chips read patients.snomed_codes so it would show, but on discharged patients only, and authoring will flag it inert. |
| SPEHR Osteoporosis | SNOMED CT | Osteoporosis as its own chip.<br>Roots: 64859006 Osteoporosis (disorder) | Patient Condition Flags<br>`src/lib/condition-flags.ts:56-60 (chips from value_set_uses) + :117-129 (reads conditions.snomed_code and patients.snomed_codes)` | NEW chip. | conditions.snomed_code (+ patients.snomed_codes for chips): 10 condition rows (3 admitted) | chart_chip | **WEAK**: Live and consumable, but folded into SPEHR Fall Risk Conditions; a separate chip adds little. Draft 'osteoporosis-bf7b1266' exists. |
| SPEHR Antiplatelet Agents | RxNorm | P2Y12 inhibitors and other antiplatelets (clopidogrel, prasugrel, ticagrelor, dipyridamole, cilostazol) as a third partner in the bleeding rule.<br>Roots: 372560006 Antiplatelet agent (substance) (verify) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:547-600 (Rule 2, reads vs.get("Anticoagulants")/vs.get("NSAIDs") by hardcoded name) + supabase/functions/_shared/safety-alerts-matching.ts:278 findBleedingConflict` | Rule 2 hardcodes the two set names Anticoagulants and NSAIDs (safety-alerts-engine.ts:404,552); an antiplatelet partner needs the generalised pair kind. | medication_orders.rxnorm_code: 12 clopidogrel orders (236991); 0 pts on an antiplatelet and an anticoagulant | drug_pair_alert (PROPOSED) | **WEAK**: Drug side is live but the pair never occurs in the data (aspirin is already in NSAIDs). |
| SPEHR Beta Blockers | RxNorm | Beta-adrenergic blockers (non-selective most relevant) vs asthma.<br>Roots: 373254001 Beta adrenergic receptor antagonist (substance) | CPOE Drug-Disease Check<br>`src/lib/contraindications.ts:19-70 (CONTRAINDICATIONS regex table) + src/components/physician/CdsHookAlert.tsx:36-68 (static rules unless a clinical_application=CDS set name-matches the drug, contraindications.ts:105-173) (rule at :29-37)` | Regex /metoprolol\|propranolol\|...\|beta blocker/ x /asthma\|reactive airway\|bronchospasm/. | medication_orders.rxnorm_code x conditions.snomed_code: 13 orders (metoprolol, labetalol); 0 pts with asthma | drug_condition_alert (PROPOSED) | **WEAK**: No co-occurrence; worth doing only once drug_condition_alert exists (cheap one-root rule). |
| SPEHR High-Alert Medications | RxNorm | ISMP high-alert medications in the acute setting: insulins, anticoagulants, opioids, concentrated electrolytes (IV potassium, magnesium sulfate), adrenergic agonists (epinephrine), antiarrhythmics (adenosine, amiodarone).<br>Roots: members: insulin, heparin, enoxaparin, apixaban, morphine, oxycodone, hydromorphone, fentanyl, potassium chloride, magnesium sulfate, epinephrine, norepinephrine, adenosine, amiodarone | Medication High-Alert Flag (new)<br>`hardcoded is_high_alert in supabase/migrations/20261207170000_formulary_seed.sql:6-50 and supabase/functions/fhir-inbound-poll/index.ts:194; nothing in src reads it (candidate reader: src/routes/pharmacy-queue.tsx:261 order list / MAR)` | Hardcoded formulary_catalog.is_high_alert booleans (13 drugs). | medication_orders.rxnorm_code: 139 orders, 130 pts | med_flag (PROPOSED) | **WEAK**: Wide live coverage, but no code reads a high-alert flag today, so the set would have a consumer in name only.<br>Needs: med_flag kind and a reader (badge on pharmacy queue / MAR). |
| SPEHR Renal Function Tests | LOINC | Serum creatinine and eGFR results that gate the renal-dosing / nephrotoxin alerts.<br>Roots: 2160-0 Creatinine [Mass/volume] in Serum or Plasma; 33914-3 / 62238-1 / 98979-8 eGFR | CPOE Drug-Disease Check<br>`src/lib/contraindications.ts:19-70 (CONTRAINDICATIONS regex table) + src/components/physician/CdsHookAlert.tsx:36-68 (static rules unless a clinical_application=CDS set name-matches the drug, contraindications.ts:105-173)` | Text 'egfr.*<.*30' in contraindications.ts:47. | lab_results.loinc_code (authoring counts lab_orders.loinc_code): 69 creatinine results; 7 pts >= 2.0 mg/dL; no eGFR LOINC in the data | drug_lab_alert (PROPOSED) | **WEAK**: Two LOINC codes do not need a value set; a threshold rule needs a new kind. Do after drug_condition_alert. |
| SPEHR Serum Potassium Tests | LOINC | Serum/plasma potassium results gating the RAAS hyperkalaemia rule.<br>Roots: 2823-3 Potassium [Moles/volume] in Serum or Plasma; 6298-4 Potassium [Moles/volume] in Blood | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:547-600 (Rule 2, reads vs.get("Anticoagulants")/vs.get("NSAIDs") by hardcoded name) + supabase/functions/_shared/safety-alerts-matching.ts:278 findBleedingConflict` | Text 'k+ high' in contraindications.ts:40. | lab_results.loinc_code: 28 results; 1 pt >= 5.5 (on lisinopril) | drug_lab_alert (PROPOSED) | **WEAK**: One-code set; threshold logic is the work, not the codes. |
| SPEHR Phenanthrene Opioid Allergens | SNOMED CT | Allergen half (SNOMED substances morphine 373529000, codeine 387494007, hydromorphone, oxycodone) paired with the held 'Phenanthrene Opioid Drugs' set.<br>Roots: 373529000 Morphine (substance); 387494007 Codeine (substance) | Safety Alerts Engine · Drug-Allergy<br>`src/lib/safety-alerts-engine.ts:362-394 loadAllergyPairs + :482-496; supabase/functions/_shared/safety-alerts-matching.ts:236 pairAllergyMatch` | Allergen-side code match; today only the name/alias path (classTokensWithAliases) could match, and only once the drug set is published. | allergies.substance_snomed: 81 active allergies (morphine 42, codeine 39); 3 pts with such an allergy and a morphine/oxycodone order | allergen_drug_pair | **WEAK**: The gap is the drug half: packet 'phenanthrene-opioid-drugs' is held at needs_clinical_decision. Decide that first; the alias path then fires without this set. |
| Penicillin allergen x Cephalosporin Drugs (cross-reactivity pair) | SNOMED CT + RxNorm | Penicillin allergy vs cephalosporin orders (cross-reactivity <2%).<br>Roots: existing: SPEHR Penicillin and Beta Lactam Allergens; existing dependency: Cephalosporin Drugs | Safety Alerts Engine · Drug-Allergy<br>`src/lib/safety-alerts-engine.ts:362-394` | NEW pair under purpose 'penicillin'. | allergies.substance_snomed x medication_orders.rxnorm_code: 5 pts with penicillin allergy and a ceftriaxone/cefepime/cefazolin order | allergen_drug_pair | **WEAK**: Would fire HIGH and hold the order for a low-risk pairing; needs a lower severity the pair mechanism lacks. |
| SPEHR Septic Shock | SNOMED CT | Septic shock: extra septic-shock order-set trigger codes (cds-order-sets.ts:115 'none today').<br>Roots: 76571007 Septic shock (disorder) | CDS Order Sets<br>`src/lib/cds-order-sets.ts:114-126` | Base code 76571007 is hardcoded; a set would add descendants. | conditions.snomed_code; patients.snomed_codes: 0 anywhere | order_set_trigger | **SKIP**: Matches nothing in the data; would be retired. |
| SPEHR Opioid Analgesics + SPEHR Benzodiazepines | RxNorm | Opioid + benzodiazepine respiratory-depression pair.<br>Roots: 360204007 Opioid analgesic (substance) (verify); 372664007 Benzodiazepine (substance) | Safety Alerts Engine<br>`src/lib/safety-alerts-engine.ts:547-600 (Rule 2, reads vs.get("Anticoagulants")/vs.get("NSAIDs") by hardcoded name) + supabase/functions/_shared/safety-alerts-matching.ts:278 findBleedingConflict; src/lib/safety-alert-resolution.ts:101 already has resolution text for this family` | NEW pair. | medication_orders.rxnorm_code: opioids 9 orders (morphine HCl, oxycodone); benzodiazepines 0 | drug_pair_alert (PROPOSED) | **SKIP**: The benzodiazepine half matches nothing; it would be retired. |
| SPEHR Critical Lab Results | LOINC | Panic-value analytes (K+, Na+, glucose, lactate, troponin, pH, INR).<br>Roots: 2823-3; 2951-2; 2345-7; 2524-7; 10839-9; 2744-1; 6301-6 | (none)<br>`src/routes/lab-board.tsx:339-346 uses a per-result 'CRITICAL' flag, not a code list` | Nothing; criticality is carried per result. | lab_results.loinc_code: all 7 analytes present (every lab_results row is flagged abnormal) | (none) | **SKIP**: No consumer gates a safety alert on a LOINC list; the flag already comes with the result. |
| SPEHR Pregnancy and Lactation Conditions | SNOMED CT | Pregnancy / breastfeeding flags for teratogen checks.<br>Roots: 77386006 Pregnancy (finding); 169750002 Mother currently breast-feeding (finding) | (none)<br>`no reader; only scenario text in src/lib/auto-doc-catalog.ts:475` | Nothing. | conditions.snomed_code: 0 | chart_chip | **SKIP**: No pregnancy codes in the data; would be retired. |
| SPEHR Pressure Injury Risk Conditions | SNOMED CT | Pressure ulcer / injury and immobility conditions (Braden context).<br>Roots: 399912005 Pressure injury (disorder) | (none)<br>`no Braden/pressure-injury code anywhere in src` | Nothing. | conditions.snomed_code: 0 pressure-injury codes (1 right hemiparesis) | chart_chip | **SKIP**: Matches nothing and nothing reads it. |

## UseSpecs for the sets that are ready on import

Each one is a `value_set_dependencies` row (consumer, `value_set_name`, `lookup_mode` by_name) plus this `consumer_ref.use` on the packet. "Finish in SPEHR" (`packet_link_use`) inserts the `value_set_uses` row.

**SPEHR Heart Failure**

```json
{
  "use_type": "chart_chip",
  "consumer": "Patient Condition Flags",
  "value_set_name": "SPEHR Heart Failure",
  "config": {
    "label": "HF",
    "title": "Heart failure",
    "order": 90
  }
}
```

**SPEHR Chronic Kidney Disease**

```json
{
  "use_type": "chart_chip",
  "consumer": "Patient Condition Flags",
  "value_set_name": "SPEHR Chronic Kidney Disease",
  "config": {
    "label": "CKD",
    "title": "Chronic kidney disease",
    "order": 100
  }
}
```

**SPEHR Fall Risk Conditions**

```json
{
  "use_type": "chart_chip",
  "consumer": "Patient Condition Flags",
  "value_set_name": "SPEHR Fall Risk Conditions",
  "config": {
    "label": "Fall risk",
    "title": "Fall risk: fall, fracture, syncope, delirium or osteoporosis on record",
    "order": 130
  }
}
```

**SPEHR Ischemic Stroke (existing published set)**

```json
{
  "use_type": "condition_alert",
  "consumer": "Safety Alerts Engine",
  "value_set_name": "SPEHR Ischemic Stroke",
  "config": {
    "rule_key": "rule5-stroke-signs",
    "message": "🔴 Stroke Warning Sign — immediate neurological assessment, activate the stroke pathway",
    "severity": "CRITICAL",
    "kind": "Clinical-Acuity",
    "rule_order": 5,
    "set_order": 3
  }
}
```

**SPEHR Malignant Neoplastic Disease**

```json
{
  "use_type": "chart_chip",
  "consumer": "Patient Condition Flags",
  "value_set_name": "SPEHR Malignant Neoplastic Disease",
  "config": {
    "label": "Cancer",
    "title": "Malignant neoplastic disease",
    "order": 120
  }
}
```

**Confusional state (existing published set)**

```json
{
  "use_type": "condition_alert",
  "consumer": "Safety Alerts Engine",
  "value_set_name": "Confusional state",
  "config": {
    "rule_key": "rule6-acute-confusion",
    "message": "⚠ Acute Confusion — screen for delirium (CAM), review sedatives and anticholinergics, start fall precautions",
    "severity": "HIGH",
    "kind": "Clinical-Acuity",
    "rule_order": 6,
    "set_order": 1
  }
}
```

**SPEHR Hyperglycemic Crisis**

```json
{
  "use_type": "condition_alert",
  "consumer": "Safety Alerts Engine",
  "value_set_name": "SPEHR Hyperglycemic Crisis",
  "config": {
    "rule_key": "rule7-hyperglycaemic-crisis",
    "message": "⚠ Hyperglycaemic Crisis — DKA/HHS protocol: insulin infusion, hourly glucose, potassium before insulin, ketones and ABG",
    "severity": "HIGH",
    "kind": "Clinical-Acuity",
    "rule_order": 7,
    "set_order": 1
  }
}
```

**SPEHR Asthma**

```json
{
  "use_type": "chart_chip",
  "consumer": "Patient Condition Flags",
  "value_set_name": "SPEHR Asthma",
  "config": {
    "label": "Asthma",
    "title": "Asthma",
    "order": 110
  }
}
```

**Fall (existing published set)**

```json
{
  "use_type": "chart_chip",
  "consumer": "Patient Condition Flags",
  "value_set_name": "Fall",
  "config": {
    "label": "Fall",
    "title": "Fall on record",
    "order": 135
  }
}
```

## Proposed new use kinds (only where an existing kind cannot express the behaviour)

| Kind | Consumer | Config | What it generalises |
|------|----------|--------|---------------------|
| `drug_pair_alert` | Safety Alerts Engine (`runMedicationOrderRules`) | `rule_key`, `partner_set`, `self_pair`, `message`, `severity` HIGH\|CRITICAL, `kind` "Drug-Drug" | Rule 2 (`findBleedingConflict`, safety-alerts-matching.ts:278), which hardcodes the set names "Anticoagulants" and "NSAIDs" at safety-alerts-engine.ts:404,552. The bleeding rule becomes two rows of this kind. |
| `drug_condition_alert` | CPOE Drug-Disease Check (`CdsHookAlert`) | `rule_key`, `condition_set`, `severity` CONTRAINDICATION\|CAUTION\|INFO, `rationale` | The `CONTRAINDICATIONS` regex table (contraindications.ts:19-70) and the name-substring lookup `checkDrugDiseaseFromValueSets` (:105-173). It would match patient condition codes instead of display text. |
| `drug_lab_alert` | either of the above | `drug_set`, `comparator`, `severity` | The renal and potassium text clauses. Lowest priority. |
| `med_flag` | Medication High-Alert Flag (new reader on pharmacy queue / MAR) | `flag`, `label`, `independent_double_check`, `order` | `formulary_catalog.is_high_alert`, which is seeded by hand and read by nothing. |

`allergen_drug_pair` is not a `value_set_uses` type. It is two `value_set_dependencies` rows under consumer `Safety Alerts Engine · Drug-Allergy`, with `lookup_mode` allergen/drug and a shared `purpose`, read by `loadAllergyPairs` (safety-alerts-engine.ts:362). It works today with no code change.

## Existing briefs and sets (not duplicated here): live check

| Brief / set | Status | Live match today | Note |
|-------------|--------|------------------|------|
| Isolation Precaution Diagnoses | authoring_in_vsac | **0**: no MRSA, C. difficile, TB, influenza, COVID-19, measles or varicella code in `conditions` | Readers (ClinicalTriggersBanner.tsx:66-80, BedManagementBoard.tsx:132-151) read `conditions.snomed_code` only. Expect an inert flag. The only infection-control-like code is Viral URI, and only in `patients.snomed_codes` (12 pts). |
| Specialist Consult Triggers | authoring_in_vsac | yes: ischemic stroke 46, AF 48, heart failure 23, lung cancer 10, sepsis 2, hip fracture 1 | Fine. |
| Penicillin Allergy RXNORM(optum) | authoring_in_vsac | yes: 193 penicillin allergies, about 40 penicillin-class orders | Fine (Rule 1 name path). |
| Cephalosporin Allergens | authoring_in_vsac | yes: 41 cefazolin allergies (387470007); 4 pts also have a cephalosporin order | Its drug partner, the `Cephalosporin Drugs` dependency, has no brief of its own. |
| NSAID Hypersensitivity Allergens | authoring_in_vsac | **0**: no NSAID allergy is charted | Inert today. |
| Iodine/Contrast Allergens, Iodinated Contrast Agents | authoring_in_vsac | **0**: no contrast allergy, and no contrast agent in `medication_orders` (contrast is in `radiology_orders`, 297 rows, which neither set's consumer reads) | Inert today. |
| Sulfonamide Antibacterial Drugs, Phenanthrene Opioid Drugs, Cefazolin Drugs | needs_clinical_decision | sulfa 92 allergies / 1 co-occurring order; opioid 81 allergies / **3** co-occurring; cefazolin 41 allergies / **4** co-occurring | The cheapest safety gain in this area: make the held clinical decisions. Today these patients get no allergy alert. |
| Published but unbound: Fall, Confusional state, Dyspnea, Abdominal pain, Backache | published, no dependency | Fall 9, Confusional state 5, Dyspnea 55, Abdominal pain 14, Backache 31 rows | Fall and Confusional state are wired above. Dyspnea, Abdominal pain and Backache are symptoms outside wave 1, so they will retire unless a later wave uses them. |

## Findings that change what "live" means

1. **Most acute-pathway codes live only in `patients.snomed_codes`.** ACS (74 pts), febrile neutropenia (22), severe sepsis (19), hyperglycaemic crisis (19), PE (13), anaphylaxis (13), acute respiratory failure (15) and GI bleed (12) are stored there, but not in `conditions`. Condition alerts, CDS order-set triggers and the isolation/consult banners all read `conditions.snomed_code`. Only chart chips (and the discharge narrative) read `patients.snomed_codes`. The authoring live-match check (`liveMatchColumns`, requirement-content.ts:174) does not count it either, so these sets would be authored as "inert". Making the CDS watcher and `liveMatchColumns` read `patients.snomed_codes` would turn the four WEAK pathway sets into STRONG ones.
2. **Every `nlp_audit_logs` row is `pending` (125 rows, none approved),** so the NLP stream-A trigger path feeds nothing today.
3. **Keyword pathway pills miss the data.** `classifyAlert` (nursing-board.tsx:79-85) matches `stemi` and `dka`, but the diagnoses in the data read "Acute Coronary Syndrome" (74) and "Hyperglycemic Crisis (Type 2 Diabetes)" (19), so the Cath Lab and DKA pills never show. Only "Severe Sepsis" and "Acute Ischemic Stroke" match. A `board_pill`-style use over `patients.snomed_codes` with SPEHR Acute Coronary Syndrome and SPEHR Hyperglycemic Crisis would fix this. It is not costed here.
4. **The drug-disease regex table is almost dead.** Of the 7 rules in contraindications.ts, the QT, hyperkalaemia, metformin and nitrate rules can never fire on this data: there are no QT, hyperkalaemia or AKI conditions and no metformin or PDE-5 orders. The interactions that really occur are drug x drug (QT x QT, ACEi x potassium) and drug x CKD.
5. **`coding_lookup` writes the matched code into `conditions.icd10_code`** (admit-patient.ts:480-487), even for SNOMED targets such as CAP 385093006. So it cannot be used to make pathway sets visible to SNOMED-reading consumers.
6. **Medication orders are coded at ingredient or precise-ingredient level** (e.g. 1298839 azithromycin monohydrate, 203148 ondansetron HCl, 235751 morphine HCl). Drug sets must keep PIN in `DRUG_TTYS`, which they do.
7. The published `Type 2 diabetes mellitus` chip set (14 codes) does not contain 368051000119109, which 19 hyperglycaemic-crisis patients carry. Worth a re-expansion check.

## Not verified

- Root concept IDs (and the 'verify' ones in particular) have not been checked against UMLS or VSAC; RxNorm class roots depend on the SNOMED substance to RxNorm crosswalk in requirement-content-io.ts.
- The live counts use my own candidate member codes (live codes plus obvious descendants), not a real hierarchy expansion. A full expansion can only add matches.
- Rule expansion sizes (for example Malignant neoplastic disease against RULE_MAX 5000) were not measured.
- Checked: `conditionAlertRules` (value-set-uses.ts:407) takes a rule's message and severity from its `set_order` 1 row. Binding SPEHR Ischemic Stroke at rule 5, `set_order` 3, therefore keeps the existing rule-5 message.
- Co-occurrence counts ignore order timing (an order from a previous admission counts). The real alert only looks at current non-cancelled orders.
