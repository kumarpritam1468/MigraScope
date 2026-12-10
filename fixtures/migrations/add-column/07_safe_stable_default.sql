-- id: add-column/stable-default
-- expect: safe
-- table: orders
-- min_pg: 11
-- description: now() is STABLE, evaluated once, so the fast default applies.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD COLUMN imported_at timestamptz DEFAULT now();
