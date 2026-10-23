-- PROPOSAL ONLY. NOT A MIGRATION. NOT EXECUTED.
-- Only after independent ownership/provider review and separate authorization.
-- This retains the row and provider resource; IGNORED hides this candidate.
-- Default ROLLBACK restores every original column. Do not replace with COMMIT
-- without an exported before-image, separately reviewed inverse and approval.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT * FROM brightpath.classes
WHERE id='3da74a4e-0659-49ec-aa3e-289ee668f0b8' FOR UPDATE;
SELECT * FROM brightpath.zoom_class_mappings
WHERE class_id='3da74a4e-0659-49ec-aa3e-289ee668f0b8'
   OR (provider_account_key='ZOOM_ACCOUNT_1' AND zoom_meeting_id='86458348817')
FOR UPDATE;
LOCK TABLE brightpath.class_slot_provider_mappings, brightpath.zoom_booking_requests
  IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE residue_before ON COMMIT DROP AS
SELECT * FROM brightpath.zoom_class_mappings
WHERE provider_account_key='ZOOM_ACCOUNT_1' AND zoom_meeting_id='86458348817';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM brightpath.classes
    WHERE id='3da74a4e-0659-49ec-aa3e-289ee668f0b8' AND status='ARCHIVED')
    OR (SELECT count(*) FROM residue_before WHERE
      class_id='3da74a4e-0659-49ec-aa3e-289ee668f0b8'
      AND class_slot_id IS NULL AND disposition='LINKED'
      AND reconciliation_state='MATCHED') <> 1
    OR NOT EXISTS (SELECT 1 FROM brightpath.zoom_class_mappings m
      JOIN brightpath.class_slot_provider_mappings p
      ON p.slot_id=m.class_slot_id AND p.provider='ZOOM'
      AND p.provider_account_key=m.provider_account_key
      AND p.external_resource_id=m.zoom_meeting_id
      WHERE m.provider_account_key='ZOOM_ACCOUNT_1' AND m.zoom_meeting_id='81377615375'
      AND m.class_id='3da74a4e-0659-49ec-aa3e-289ee668f0b8'
      AND m.class_slot_id='0c0fd887-bab7-498d-adeb-4fce77e9c855'
      AND m.disposition='LINKED')
    OR EXISTS (SELECT 1 FROM brightpath.class_slot_provider_mappings
      WHERE provider='ZOOM' AND provider_account_key='ZOOM_ACCOUNT_1'
      AND (external_resource_id='86458348817' OR external_resource_id LIKE 'zoom-series:86458348817:slot:%'))
    OR EXISTS (SELECT 1 FROM brightpath.zoom_booking_requests
      WHERE provider_account_key='ZOOM_ACCOUNT_1' AND provider_meeting_id='86458348817')
  THEN RAISE EXCEPTION 'Residue review preconditions changed; no correction permitted';
  END IF;
END $$;
UPDATE brightpath.zoom_class_mappings
SET disposition='IGNORED',class_id=NULL,updated_at=CURRENT_TIMESTAMP
WHERE provider_account_key='ZOOM_ACCOUNT_1' AND zoom_meeting_id='86458348817'
  AND class_id='3da74a4e-0659-49ec-aa3e-289ee668f0b8'
  AND class_slot_id IS NULL AND disposition='LINKED'
RETURNING *;
-- Verify proposed after-image alongside complete before-image.
SELECT 'before' AS frame,to_jsonb(b) AS mapping FROM residue_before b
UNION ALL
SELECT 'proposed',to_jsonb(m) FROM brightpath.zoom_class_mappings m
WHERE provider_account_key='ZOOM_ACCOUNT_1' AND zoom_meeting_id='86458348817';
SELECT status FROM brightpath.classes WHERE id='3da74a4e-0659-49ec-aa3e-289ee668f0b8';
SELECT * FROM brightpath.zoom_class_mappings
WHERE provider_account_key='ZOOM_ACCOUNT_1' AND zoom_meeting_id IN ('81377615375','88367933509');
ROLLBACK;
-- Verification after rollback: old row must still be LINKED to the original Class.
SELECT * FROM brightpath.zoom_class_mappings
WHERE provider_account_key='ZOOM_ACCOUNT_1' AND zoom_meeting_id='86458348817';
