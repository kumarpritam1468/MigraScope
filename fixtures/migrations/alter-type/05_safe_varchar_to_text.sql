-- id: alter-type/varchar-to-text
-- expect: safe
-- table: orders
-- description: varchar(n) -> text is binary-coercible.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN note TYPE text;
