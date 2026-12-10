-- id: misc/refresh-matview-concurrently
-- expect: safe
-- table: order_totals
-- description: REFRESH ... CONCURRENTLY takes EXCLUSIVE: readers continue.
-- @migration
REFRESH MATERIALIZED VIEW CONCURRENTLY order_totals;
