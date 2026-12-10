-- id: alter-type/varchar-widen
-- expect: safe
-- table: orders
-- description: Increasing a varchar limit is binary-coercible (no rewrite). Is orders_note_idx rebuilt?
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN note TYPE varchar(100);
