-- id: table-maintenance/vacuum-full
-- expect: unsafe
-- rule: table-rewrite-maintenance
-- table: orders
-- transactional: false
-- description: VACUUM FULL rewrites the table under ACCESS EXCLUSIVE.
-- @migration
VACUUM FULL orders;
