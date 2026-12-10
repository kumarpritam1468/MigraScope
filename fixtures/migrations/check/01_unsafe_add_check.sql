-- id: check/validated
-- expect: unsafe
-- rule: add-check-validated
-- table: orders
-- description: A validated CHECK scans the table under ACCESS EXCLUSIVE.
-- @migration
ALTER TABLE orders ADD CONSTRAINT orders_amount_positive CHECK (amount > 0);
