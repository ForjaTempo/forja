-- Phase SWAP-FIX: snapshot tokenIn/tokenOut decimals at swap time so history and
-- analytics can format per-row (TIP20_DECIMALS=6 was applied to every token
-- regardless of its real decimals, producing silent data corruption for any
-- 18-decimal ERC-20 that happened to be routable via a v4 pool).
--
-- Defaults to 6 for existing rows — correct for the vast majority of Tempo
-- tokens (PathUSD, stablecoin group, TIP-20 factory mints). A backfill script
-- may later overwrite rows where the real token has different decimals.

ALTER TABLE "swaps"
    ADD COLUMN "token_in_decimals" smallint NOT NULL DEFAULT 6;

ALTER TABLE "swaps"
    ADD COLUMN "token_out_decimals" smallint NOT NULL DEFAULT 6;
