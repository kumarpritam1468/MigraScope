-- id: misc/refresh-matview
-- expect: unsafe
-- rule: refresh-matview
-- table: order_totals
-- description: Plain REFRESH takes ACCESS EXCLUSIVE on the view: readers block.
-- @migration
REFRESH MATERIALIZED VIEW order_totals;
