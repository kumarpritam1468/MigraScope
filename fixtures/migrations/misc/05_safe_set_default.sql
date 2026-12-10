-- id: misc/set-default
-- expect: safe
-- table: orders
-- description: Changing a default affects only new rows.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'new';
