-- id: unique-pk/add-unique
-- expect: unsafe
-- rule: add-unique-constraint
-- table: orders
-- description: ADD UNIQUE builds an index under ACCESS EXCLUSIVE.
-- @migration
ALTER TABLE orders ADD CONSTRAINT orders_number_key UNIQUE (number);
