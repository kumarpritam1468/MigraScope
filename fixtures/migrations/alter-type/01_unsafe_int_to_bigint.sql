-- id: alter-type/int-to-bigint
-- expect: unsafe
-- rule: alter-column-type
-- table: orders
-- description: int -> bigint is not binary-coercible: rewrite plus rebuild of the primary key index.
-- @migration
ALTER TABLE orders ALTER COLUMN id TYPE bigint;
