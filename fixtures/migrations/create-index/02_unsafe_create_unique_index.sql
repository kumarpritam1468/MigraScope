-- id: create-index/unique
-- expect: unsafe
-- rule: create-index-non-concurrent
-- table: orders
-- description: Same as plain CREATE INDEX, for a unique index.
-- @migration
CREATE UNIQUE INDEX orders_number_uq ON orders (number);
