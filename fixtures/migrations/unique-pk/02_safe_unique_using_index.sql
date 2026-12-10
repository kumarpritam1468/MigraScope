-- id: unique-pk/unique-using-index
-- expect: safe
-- table: orders
-- transactional: false
-- description: Build the unique index concurrently, then attach it as a constraint (catalog-only).
-- @migration
CREATE UNIQUE INDEX CONCURRENTLY orders_number_uq ON orders (number);
SET lock_timeout = '2s';
ALTER TABLE orders ADD CONSTRAINT orders_number_key UNIQUE USING INDEX orders_number_uq;
