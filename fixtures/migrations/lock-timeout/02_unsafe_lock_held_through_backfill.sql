-- id: lock-timeout/lock-held-through-backfill
-- expect: unsafe
-- rule: lock-held-across-transaction
-- table: orders
-- harness: false
-- description: The ACCESS EXCLUSIVE from ADD COLUMN is held until COMMIT, i.e. through the full-table UPDATE. Analyzer-only fixture.
-- @migration
BEGIN;
SET lock_timeout = '2s';
ALTER TABLE orders ADD COLUMN coupon text;
UPDATE orders SET coupon = 'NONE';
COMMIT;
