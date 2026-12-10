-- id: add-column/constant-default-not-null
-- expect: safe
-- table: orders
-- min_pg: 11
-- description: Constant default uses the PG 11+ fast default (attmissingval); NOT NULL needs no scan.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ADD COLUMN priority integer NOT NULL DEFAULT 0;
