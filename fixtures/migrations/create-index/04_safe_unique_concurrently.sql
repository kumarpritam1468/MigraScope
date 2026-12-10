-- id: create-index/unique-concurrently
-- expect: safe
-- table: orders
-- transactional: false
-- description: Unique index built concurrently.
-- @migration
CREATE UNIQUE INDEX CONCURRENTLY orders_number_uq ON orders (number);
