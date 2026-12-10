-- id: misc/create-trigger
-- expect: unsafe
-- rule: create-trigger
-- table: orders
-- description: CREATE TRIGGER takes SHARE ROW EXCLUSIVE: blocks writes briefly.
-- @setup
CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.created_at := now(); RETURN NEW; END $$;
-- @migration
CREATE TRIGGER orders_touch BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION touch();
