-- Canonical store for user-curated per-token metadata that must survive a
-- token_hub_cache rebuild. Currently only logo_uri / logo_source belong here
-- (user_upload path only); token_list logos stay cache-only because they're
-- re-derivable from the external token list, and launchpad images live in
-- launches.image_uri.
--
-- Before this table, a user-uploaded token logo lived exclusively in
-- token_hub_cache. token_list_sync preserved it on normal upserts, but any
-- full cache wipe (migration, reindex, manual rebuild) would lose every
-- logo the community had uploaded. token_identity decouples "durable user
-- intent" from "fast denormalized read surface".

CREATE TABLE "token_identity" (
    "id" serial PRIMARY KEY,
    "address" text NOT NULL UNIQUE,
    "logo_uri" text,
    "logo_source" text,
    "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "token_identity_address_idx" ON "token_identity" ("address");

-- Backfill: pull every user-uploaded logo out of the cache into the new
-- canonical store. On conflict keep the first one — cache is single-row-per-
-- address so duplicates shouldn't exist, but be defensive.
INSERT INTO "token_identity" ("address", "logo_uri", "logo_source", "updated_at")
SELECT "address", "logo_uri", "logo_source", now()
FROM "token_hub_cache"
WHERE "logo_uri" IS NOT NULL AND "logo_source" = 'user_upload'
ON CONFLICT ("address") DO NOTHING;
