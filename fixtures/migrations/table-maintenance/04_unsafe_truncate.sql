-- id: table-maintenance/truncate
-- expect: unsafe
-- rule: truncate
-- table: orders
-- description: TRUNCATE takes ACCESS EXCLUSIVE and swaps in a new empty file.
-- @migration
TRUNCATE orders;
