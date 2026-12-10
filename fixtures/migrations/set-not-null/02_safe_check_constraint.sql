-- id: set-not-null/via-check
-- expect: safe
-- table: orders
-- min_pg: 12
-- description: PG 12+ skips the SET NOT NULL scan when a valid CHECK (col IS NOT NULL) exists.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD CONSTRAINT orders_status_nn CHECK (status IS NOT NULL) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_status_nn;
ALTER TABLE orders ALTER COLUMN status SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_status_nn;
