-- Patient safety: the safety-alert SLA sweep must never re-create a drug it just rejected.
--
-- When a rejected order was not recognised as a penicillin, a cephalosporin or a sulfa drug (a hard-coded word list),
-- the ELSE branch inserted the SAME drug again as PENDING_PHARMACY. That re-ordered every rejected anticoagulant,
-- NSAID or other drug the list did not name, so the conflict the alert had just rejected went straight back to
-- pharmacy.
--
-- Now:
--   * Penicillin membership comes first from the published value set (the drug-mode set bound to the
--     'penicillin' purpose of "Safety Alerts Engine · Drug-Allergy", "Penicillin Class Drugs"); the word list stays
--     as a fallback so nothing that was substituted before is missed.
--   * A drug in no recognised class is NOT re-created. The rejection stands and a person decides.
--   * The substitution variables are reset for every alert (they used to carry over from the previous alert).
-- Everything else in the function is unchanged.
CREATE OR REPLACE FUNCTION public.sweep_stalled_clinical_orders()
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
  alert_row RECORD;
  decision text;
  physician_name text;
  orig_order RECORD;
  now_iso timestamptz := now();
  score int;
  reason_text text;
  alt_drug_name text;
  alt_dose text;
  alt_route text;
  alt_freq text;
  alt_rxnorm text;
  alt_rxnorm_display text;
  src_drug text;
  in_penicillin_set boolean;
  lab_row RECORD;
  lr RECORD;
  automation_on boolean;
BEGIN
  SELECT COALESCE(automation_enabled, true) INTO automation_on
  FROM system_settings
  WHERE id = 1;

  IF automation_on IS NULL THEN
    automation_on := true;
  END IF;

  IF automation_on THEN
    UPDATE medication_orders mo
       SET status = 'Pending Verification',
           approved_at = COALESCE(mo.approved_at, now_iso),
           updated_at = now_iso
     WHERE upper(mo.status) IN ('ORDERED')
       AND mo.created_at < now_iso - interval '30 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM clinical_safety_alerts a
          WHERE a.medication_order_id = mo.id
            AND a.status = 'Pending Review'
       );

    UPDATE medication_orders mo
       SET status = 'Dispensed',
           dispensed_at = COALESCE(mo.dispensed_at, now_iso),
           updated_at = now_iso
     WHERE upper(mo.status) IN ('PENDING VERIFICATION', 'PENDING_VERIFICATION', 'PENDING_PHARMACY', 'PENDING')
       AND mo.created_at < now_iso - interval '45 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM clinical_safety_alerts a
          WHERE a.medication_order_id = mo.id
            AND a.status = 'Pending Review'
       );

    UPDATE medication_orders mo
       SET status = 'Administered',
           administered_at = COALESCE(mo.administered_at, now_iso),
           updated_at = now_iso
     WHERE upper(mo.status) IN ('DISPENSED')
       AND mo.created_at < now_iso - interval '90 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM clinical_safety_alerts a
          WHERE a.medication_order_id = mo.id
            AND a.status = 'Pending Review'
       );
  END IF;

  IF automation_on THEN
    UPDATE lab_orders
       SET status = 'Processing',
           collected_at = COALESCE(collected_at, now_iso)
     WHERE upper(status) IN ('ORDERED', 'PENDING COLLECTION')
       AND created_at < now_iso - interval '30 seconds';

    FOR lab_row IN
      SELECT * FROM lab_orders
      WHERE upper(status) = 'PROCESSING'
        AND created_at < now_iso - interval '90 seconds'
    LOOP
      SELECT * INTO lr FROM resolve_simulated_lab_result(lab_row.test_type);
      IF lr.loinc_code IS NOT NULL THEN
        UPDATE lab_orders SET
          status = 'Reported',
          resulted_at = COALESCE(resulted_at, now_iso),
          result_value = COALESCE(result_value, lr.analyte || ': ' || lr.value_num || ' ' || lr.unit || ' [' || lr.flag || ', ref ' || lr.reference_range || '] — auto-finalized by workflow sweep'),
          loinc_code = COALESCE(loinc_code, lr.loinc_code),
          loinc_display = COALESCE(loinc_display, lr.loinc_display),
          coding_source = COALESCE(coding_source, 'protocol'),
          coded_at = COALESCE(coded_at, now_iso),
          results_data = COALESCE(results_data, jsonb_build_array(jsonb_build_object(
            'test', lr.analyte, 'name', lr.analyte, 'analyte', lr.analyte,
            'value', lr.value_num, 'unit', lr.unit, 'flag', lr.flag,
            'reference', lr.reference_range, 'range', lr.reference_range, 'referenceRange', lr.reference_range,
            'loinc', lr.loinc_code
          )))
        WHERE id = lab_row.id;
      ELSE
        UPDATE lab_orders SET
          status = 'Reported',
          resulted_at = now_iso,
          result_value = COALESCE(result_value, lab_row.test_type || ': finalized by workflow sweep — structured value pending terminology mapping')
        WHERE id = lab_row.id;
      END IF;

      UPDATE patients
         SET unread_labs_alert = true
       WHERE mrn = lab_row.patient_mrn;
    END LOOP;
  END IF;

  -- Safety-alert SLA auto-decision — gated the same way as the blocks above.
  IF automation_on THEN
    FOR alert_row IN
      SELECT * FROM clinical_safety_alerts
      WHERE status = 'Pending Review'
        AND now_iso >= COALESCE(auto_resolve_at, created_at + interval '45 seconds')
      ORDER BY created_at
    LOOP
      score := COALESCE(alert_row.risk_score, 50);
      decision := CASE WHEN score >= 50 THEN 'Rejected' ELSE 'Overridden' END;

      SELECT ordering_physician INTO physician_name
      FROM medication_orders WHERE id = alert_row.medication_order_id;
      physician_name := COALESCE(physician_name, 'Attending Physician');

      reason_text := 'Risk score ' || score || '/100 (threshold: score >= 50 = auto-Reject, < 50 = auto-Override) -> '
        || decision || '. [SLA auto-resolved on behalf of ' || physician_name || ' — 45s review window expired] '
        || COALESCE(alert_row.family, alert_row.kind, 'Safety alert');

      UPDATE clinical_safety_alerts
      SET status = decision,
          decided_by = 'AI Safety Engine (Auto-SLA)',
          decided_at = now_iso,
          rationale = reason_text,
          updated_at = now_iso
      WHERE id = alert_row.id
        AND status = 'Pending Review';

      IF FOUND AND alert_row.medication_order_id IS NOT NULL THEN
        SELECT * INTO orig_order FROM medication_orders WHERE id = alert_row.medication_order_id;

        IF decision = 'Rejected' THEN
          UPDATE medication_orders SET status = 'REJECTED_SAFETY_ALERT', updated_at = now_iso
          WHERE id = alert_row.medication_order_id;

          IF orig_order.id IS NOT NULL THEN
            src_drug := lower(COALESCE(orig_order.drug_name, orig_order.medication_name, ''));

            -- Reset for every alert: these must never carry over from the previous one.
            alt_drug_name := NULL; alt_dose := NULL; alt_route := NULL; alt_freq := NULL;
            alt_rxnorm := NULL; alt_rxnorm_display := NULL;

            -- Penicillin class by value-set membership (the set bound to the penicillin purpose).
            in_penicillin_set := orig_order.rxnorm_code IS NOT NULL AND EXISTS (
              SELECT 1
                FROM value_set_dependencies d
                JOIN custom_value_sets v ON v.id = d.value_set_id
               WHERE d.consumer = 'Safety Alerts Engine · Drug-Allergy'
                 AND d.lookup_mode = 'drug'
                 AND d.purpose = 'penicillin'
                 AND v.status = 'published'
                 AND v.codes @> jsonb_build_array(jsonb_build_object('code', orig_order.rxnorm_code::text))
            );

            IF in_penicillin_set OR src_drug ~ 'penicillin|amoxicillin|ampicillin|piperacillin|oxacillin|nafcillin|dicloxacillin|ticarcillin|carbenicillin' THEN
              alt_drug_name := 'Azithromycin';
              alt_dose := '500 mg'; alt_route := 'PO'; alt_freq := 'Daily';
              alt_rxnorm := '1298839'; alt_rxnorm_display := 'azithromycin monohydrate';
            ELSIF src_drug ~ 'cefazolin|ceftriaxone|cefepime|cephalexin|cefuroxime|cefdinir' THEN
              alt_drug_name := 'Azithromycin';
              alt_dose := '500 mg'; alt_route := 'PO'; alt_freq := 'Daily';
              alt_rxnorm := '1298839'; alt_rxnorm_display := 'azithromycin monohydrate';
            ELSIF src_drug ~ 'sulfamethoxazole|sulfa|trimethoprim' THEN
              alt_drug_name := 'Nitrofurantoin';
              alt_dose := '100 mg'; alt_route := 'PO'; alt_freq := 'BID';
              alt_rxnorm := '7454'; alt_rxnorm_display := 'nitrofurantoin';
            END IF;
            -- No recognised class: alt_drug_name stays NULL, nothing is re-created, and the rejection
            -- stands for a person to decide. (This used to re-order the same rejected drug.)

            BEGIN
              IF alt_drug_name IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM medication_orders
                WHERE coding_source = 'safety-substitution-sweep'
                  AND patient_mrn = COALESCE(orig_order.patient_mrn, orig_order.mrn, alert_row.mrn)
                  AND drug_name = alt_drug_name
                  AND created_at > now_iso - interval '2 minutes'
              ) THEN
                INSERT INTO medication_orders (
                  patient_mrn, mrn, patient_name, facility_name, drug_name, medication_name,
                  dose, route, frequency, status, ordering_physician, coding_source, term_status, created_by_type,
                  rxnorm_code, rxnorm_display, rxnorm_tty, coded_at
                ) VALUES (
                  COALESCE(orig_order.patient_mrn, orig_order.mrn, alert_row.mrn),
                  COALESCE(orig_order.mrn, alert_row.mrn),
                  orig_order.patient_name,
                  orig_order.facility_name,
                  alt_drug_name,
                  alt_drug_name,
                  alt_dose, alt_route, alt_freq,
                  'PENDING_PHARMACY',
                  physician_name,
                  'safety-substitution-sweep',
                  'Auto-substituted ' || alt_drug_name || ' in place of rejected ' || COALESCE(orig_order.drug_name, orig_order.medication_name, 'medication') || ' (allergy/interaction conflict)',
                  'automation',
                  alt_rxnorm, alt_rxnorm_display,
                  CASE WHEN alt_rxnorm IS NOT NULL THEN 'IN' ELSE NULL END,
                  CASE WHEN alt_rxnorm IS NOT NULL THEN now_iso ELSE NULL END
                );
              END IF;
            EXCEPTION
              WHEN unique_violation THEN
                NULL;
            END;
          END IF;
        ELSE
          UPDATE medication_orders SET status = 'PENDING_PHARMACY', updated_at = now_iso
          WHERE id = alert_row.medication_order_id;
        END IF;

        INSERT INTO cds_overrides (mrn, alert_type, severity, drug_name, condition_name, reason, physician_name, fired_at, decision, patient_name, facility_name, risk_score)
        VALUES (
          alert_row.mrn, alert_row.kind, COALESCE(alert_row.severity,'high'), alert_row.drug,
          CASE WHEN alert_row.kind = 'Drug-Drug' THEN alert_row.drug_b ELSE alert_row.allergy_name END,
          reason_text,
          physician_name, now_iso, decision,
          alert_row.patient_name, alert_row.facility_name, score
        );
      END IF;
    END LOOP;
  END IF;
END;
$function$;
