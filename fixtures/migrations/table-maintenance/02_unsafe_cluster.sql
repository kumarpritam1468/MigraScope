-- id: table-maintenance/cluster
-- expect: unsafe
-- rule: table-rewrite-maintenance
-- table: orders
-- description: CLUSTER rewrites the table in index order under ACCESS EXCLUSIVE.
-- @migration
CLUSTER orders USING orders_created_at_idx;
