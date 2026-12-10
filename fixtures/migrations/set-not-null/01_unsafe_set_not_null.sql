-- id: set-not-null/direct
-- expect: unsafe
-- rule: set-not-null
-- table: orders
-- description: SET NOT NULL scans the whole table under ACCESS EXCLUSIVE.
-- @migration
ALTER TABLE orders ALTER COLUMN status SET NOT NULL;
