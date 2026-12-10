-- id: table-maintenance/set-fillfactor
-- expect: safe
-- table: orders
-- description: Storage parameters are catalog-only. Which lock?
-- @migration
ALTER TABLE orders SET (fillfactor = 90);
