-- id: table-maintenance/set-unlogged
-- expect: unsafe
-- rule: table-rewrite-maintenance
-- table: orders
-- description: Changing persistence rewrites the table.
-- @migration
ALTER TABLE orders SET UNLOGGED;
