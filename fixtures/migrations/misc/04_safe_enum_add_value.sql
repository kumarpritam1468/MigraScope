-- id: misc/enum-add-value
-- expect: safe
-- table: orders
-- description: Adds an enum label. PG < 12 rejects it inside a transaction block.
-- @migration
ALTER TYPE order_kind ADD VALUE 'phone';
