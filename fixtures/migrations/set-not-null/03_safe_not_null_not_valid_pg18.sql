-- id: set-not-null/not-valid-pg18
-- expect: safe
-- table: orders
-- min_pg: 18
-- description: PG 18 lets a NOT NULL constraint be added NOT VALID and validated later.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD CONSTRAINT orders_status_not_null NOT NULL status NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_status_not_null;
