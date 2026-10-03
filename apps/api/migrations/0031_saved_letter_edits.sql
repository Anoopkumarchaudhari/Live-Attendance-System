-- 0031_saved_letter_edits.sql — a saved letter can be corrected, and says so
--
-- 0030 made a saved letter a copy that nothing reaches back into: not the template, not
-- the employee's record. That is still true. What it left out is the owner themselves —
-- a letter saved with the wrong designation, or one clause that has to read differently
-- for this person, could only be deleted and made again from scratch.
--
-- So the owner can now EDIT a saved letter: its wording, its fields, who signs each page.
-- Nothing else changes about what a saved letter is. It is still a copy, still never
-- rebuilt from the template; it is simply a copy its owner may correct.
--
-- WHY THE ROW RECORDS THAT IT WAS EDITED
--
-- A saved letter is the company's answer to "what did we give this person?". An answer
-- that can be changed after the fact has to say when it was, or the list would present a
-- letter rewritten last week under the date it was first saved, as if it had always read
-- that way. `updated_at` is NULL for a letter that has never been touched, and that NULL
-- is the statement "this is exactly what was saved".
--
-- The audit log carries the same fact with the actor's name (the route writes it); these
-- two columns exist so the LIST can show it without reading the log.

BEGIN;

ALTER TABLE saved_letters
  ADD COLUMN updated_at timestamptz,
  ADD COLUMN updated_by uuid REFERENCES users(id);

COMMIT;
