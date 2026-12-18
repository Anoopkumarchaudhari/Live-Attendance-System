-- ---------------------------------------------------------------------------
-- 0044 — Card scan OR the phone, for the same people
-- ---------------------------------------------------------------------------
--
-- Until now Card scan was exclusive: ticked, it took the Check In button off the
-- employee's phone and the ID card at the gate became the only way to punch. Groups
-- (0039) could split a roster into "card people" and "phone people", but one person
-- could not use both — and in a real workforce the split is not that tidy: most staff
-- carry a smartphone, some do not, and on the day a phone is flat or left at home the
-- card should still work.
--
-- `phone_with_card` is that choice. Only meaningful WITH Card scan:
--
--   Card scan, phone_with_card off   the card is the only way (as before — the default,
--                                    so no company changes behaviour on migration).
--   Card scan, phone_with_card on    either: the card at the gate, or the employee's own
--                                    Check In, which is then checked by Face and/or
--                                    Location exactly as a phone punch always was.
--
-- The rules, enforced here rather than remembered by a screen:
--
--   1. At least one tick (unchanged).
--   2. phone_with_card only with Card scan — on its own it means nothing.
--   3. Face and Card scan together only as alternatives (phone_with_card): the reason
--      0040 forbade the pair was that requiring both meant two scans for one punch. As
--      "either", it is the face on the phone or the card at the gate, never both.
--   4. A phone allowed beside the card needs Face or Location to check it — otherwise
--      a phone punch would be recorded on a password alone, which rule 1 exists to stop.

BEGIN;

ALTER TABLE attendance_rules
  ADD COLUMN phone_with_card boolean NOT NULL DEFAULT false;

ALTER TABLE attendance_rules DROP CONSTRAINT rules_check_method;
ALTER TABLE attendance_rules ADD CONSTRAINT rules_check_method CHECK (
  (require_face_punch OR require_location_punch OR require_qr_punch)
  AND (NOT phone_with_card OR require_qr_punch)
  AND (NOT (require_face_punch AND require_qr_punch) OR phone_with_card)
  AND (NOT phone_with_card OR require_face_punch OR require_location_punch)
);

-- The variants carry it too, so one group can be "card or phone" while another stays
-- "card only". Existing 'check' variants meant card-only when they had Card scan.
ALTER TABLE rule_overrides
  ADD COLUMN phone_with_card boolean;

UPDATE rule_overrides SET phone_with_card = false WHERE section = 'check';

ALTER TABLE rule_overrides DROP CONSTRAINT override_check_method;
ALTER TABLE rule_overrides ADD CONSTRAINT override_check_method CHECK (
  section <> 'check'
  OR (
    (require_face_punch OR require_location_punch OR require_qr_punch)
    AND (NOT COALESCE(phone_with_card, false) OR require_qr_punch)
    AND (NOT (require_face_punch AND require_qr_punch) OR COALESCE(phone_with_card, false))
    AND (NOT COALESCE(phone_with_card, false) OR require_face_punch OR require_location_punch)
  )
);

COMMIT;
