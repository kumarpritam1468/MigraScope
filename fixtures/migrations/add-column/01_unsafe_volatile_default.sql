-- id: add-column/volatile-default
-- expect: unsafe
-- rule: add-column-volatile-default
-- table: orders
-- description: Volatile default forces a full table rewrite under ACCESS EXCLUSIVE.
-- @migration
ALTER TABLE orders ADD COLUMN public_id uuid DEFAULT gen_random_uuid();
