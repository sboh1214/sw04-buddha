-- What the generated schema (0001) calls: the short public id's generator and trigram search.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
-- Ten of the 32 characters of PUBLIC_ID_ALPHABET in @buddha/shared (no 0/o, 1/i), at random: not a
-- secret, only never the account id and never reused. A collision (one in ~10^15 per pair) is a
-- unique violation, which create_profile_for_user answers with another draw.
CREATE FUNCTION gen_public_id() RETURNS varchar
LANGUAGE sql VOLATILE AS $$
  SELECT string_agg(substr('23456789abcdefghjklmnpqrstuvwxyz', 1 + floor(random() * 32)::integer, 1), '')
    FROM generate_series(1, 10);
$$;
