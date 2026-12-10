-- id: misc/drop-not-null
-- expect: safe
-- table: orders
-- description: Relaxing a constraint needs no scan.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN created_at DROP NOT NULL;
