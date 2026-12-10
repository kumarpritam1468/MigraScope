-- id: add-column/volatile-default-split
-- expect: safe
-- table: orders
-- description: Safe version of volatile-default: add, set default for new rows, backfill one batch.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD COLUMN public_id uuid;
ALTER TABLE orders ALTER COLUMN public_id SET DEFAULT gen_random_uuid();
UPDATE orders SET public_id = gen_random_uuid()
WHERE id IN (SELECT id FROM orders WHERE public_id IS NULL ORDER BY id LIMIT 5000);
