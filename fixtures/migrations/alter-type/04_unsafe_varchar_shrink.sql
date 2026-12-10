-- id: alter-type/varchar-shrink
-- expect: unsafe
-- rule: alter-column-type
-- table: orders
-- description: Decreasing a varchar limit must check every row.
-- @migration
ALTER TABLE orders ALTER COLUMN note TYPE varchar(20);
