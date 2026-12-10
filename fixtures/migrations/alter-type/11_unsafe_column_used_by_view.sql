-- id: alter-type/column-used-by-view
-- expect: unsafe
-- rule: alter-column-type-view-dependency
-- table: orders
-- description: PostgreSQL refuses to change the type of a column that a view or materialized view uses (0A000). The migration fails outright.
-- @migration
ALTER TABLE orders ALTER COLUMN amount TYPE numeric(12,2);
