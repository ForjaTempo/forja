"use server";
import { getDb, schema } from "@forja/db";
import { and, count, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { type Address, isAddress } from "viem";
import { TEMPO_STABLECOINS } from "@/lib/constants";
import { indexerClient } from "@/lib/indexer/client";
import {
	getQuoteDetailed,
	hasLiquidity,
	type QuoteFailureReason,
	type SwapQuote,
} from "@/lib/swap/quoter";

const DAY_MS = 24 * 60 * 60 * 1000;

export type SwapRow = typeof schema.swaps.$inferSelect;

export interface SwapStats {
	totalSwaps: number;
	swaps24h: number;
	uniqueSwappers: number;
	/**
	 * USD-normalized approximation, restricted to swaps where `tokenIn` is a
	 * known Tempo stablecoin (so the fee is already in USD-like units). Swaps
	 * where tokenIn is a volatile asset are excluded — summing their fees with
	 * stablecoin fees would conflate incompatible units.
	 */
	totalFeesCollectedUsd: number;
}

/**
 * Recent swap history, optionally filtered by user or token.
 * Used by /dashboard Swaps tab and the user's profile feed.
 */
export async function getSwapHistory(params: {
	user?: string;
	tokenAddress?: string;
	limit?: number;
	offset?: number;
}): Promise<{ swaps: SwapRow[]; total: number }> {
	const limit = params.limit ?? 20;
	const offset = params.offset ?? 0;

	try {
		const db = getDb();
		const conditions = [];

		if (params.user) {
			if (!isAddress(params.user)) return { swaps: [], total: 0 };
			conditions.push(eq(schema.swaps.userAddress, params.user.toLowerCase()));
		}
		if (params.tokenAddress) {
			if (!isAddress(params.tokenAddress)) return { swaps: [], total: 0 };
			const addr = params.tokenAddress.toLowerCase();
			conditions.push(or(eq(schema.swaps.tokenIn, addr), eq(schema.swaps.tokenOut, addr)));
		}

		const where = conditions.length > 0 ? and(...conditions) : undefined;

		const [rows, [totalResult]] = await Promise.all([
			db
				.select()
				.from(schema.swaps)
				.where(where)
				.orderBy(desc(schema.swaps.blockNumber), desc(schema.swaps.logIndex))
				.offset(offset)
				.limit(limit),
			db.select({ value: count() }).from(schema.swaps).where(where),
		]);

		return { swaps: rows, total: totalResult?.value ?? 0 };
	} catch (err) {
		console.error("[swaps] getSwapHistory failed:", err);
		return { swaps: [], total: 0 };
	}
}

/**
 * Aggregate swap activity for the global stats strip.
 *
 * `totalFeesCollectedUsd`: only sums fees where tokenIn is a known Tempo
 * stablecoin (USDC, USDT0, frxUSD, …). Fee is denominated in tokenIn, so for
 * stablecoin-in swaps the fee is already USD-like and normalizing by
 * token_in_decimals produces a real dollar figure. For volatile-in swaps we
 * have no on-chain quote to convert to USD, so we skip them rather than
 * display a number that would silently mix currencies.
 */
export async function getSwapStats(): Promise<SwapStats> {
	try {
		const db = getDb();
		const since24h = new Date(Date.now() - DAY_MS);
		const stables = Array.from(TEMPO_STABLECOINS);

		const [[totalResult], [recentResult], [uniqueResult], [feeResult]] = await Promise.all([
			db.select({ value: count() }).from(schema.swaps),
			db.select({ value: count() }).from(schema.swaps).where(gte(schema.swaps.createdAt, since24h)),
			db
				.select({ value: sql<number>`COUNT(DISTINCT ${schema.swaps.userAddress})` })
				.from(schema.swaps),
			db
				.select({
					// Sum each fee divided by 10^token_in_decimals, giving a scalar in
					// tokenIn units. Restricted to stablecoin-in swaps so the unit is
					// uniformly ≈USD.
					value: sql<string>`COALESCE(SUM(CAST(${schema.swaps.feeAmount} AS NUMERIC) / POWER(10, ${schema.swaps.tokenInDecimals})), 0)::TEXT`,
				})
				.from(schema.swaps)
				.where(inArray(schema.swaps.tokenIn, stables)),
		]);

		return {
			totalSwaps: totalResult?.value ?? 0,
			swaps24h: recentResult?.value ?? 0,
			uniqueSwappers: Number(uniqueResult?.value ?? 0),
			totalFeesCollectedUsd: Number(feeResult?.value ?? "0"),
		};
	} catch (err) {
		console.error("[swaps] getSwapStats failed:", err);
		return { totalSwaps: 0, swaps24h: 0, uniqueSwappers: 0, totalFeesCollectedUsd: 0 };
	}
}

/**
 * Per-token swap volume bucketed by day for chart rendering.
 *
 * Returns `volume` as a decimal number in the requested token's units (already
 * divided by its own decimals). Previous implementation summed raw `amountIn`
 * even when the queried token was `tokenOut` — mixing two different tokens'
 * raw integer amounts. Now we pick the leg that actually matches the queried
 * token and normalize by that row's snapshotted decimals.
 */
export async function getSwapVolumeByToken(
	tokenAddress: string,
	days = 30,
): Promise<Array<{ date: Date; volume: number; swapCount: number }>> {
	if (!isAddress(tokenAddress)) return [];
	try {
		const db = getDb();
		const addr = tokenAddress.toLowerCase();
		const since = new Date(Date.now() - days * DAY_MS);

		const rows = await db
			.select({
				date: sql<Date>`DATE_TRUNC('day', ${schema.swaps.createdAt})`,
				volume: sql<string>`COALESCE(SUM(
					CASE
						WHEN ${schema.swaps.tokenIn} = ${addr}
							THEN CAST(${schema.swaps.amountIn} AS NUMERIC) / POWER(10, ${schema.swaps.tokenInDecimals})
						WHEN ${schema.swaps.tokenOut} = ${addr}
							THEN CAST(${schema.swaps.amountOut} AS NUMERIC) / POWER(10, ${schema.swaps.tokenOutDecimals})
						ELSE 0
					END
				), 0)::TEXT`,
				swapCount: count(),
			})
			.from(schema.swaps)
			.where(
				and(
					or(eq(schema.swaps.tokenIn, addr), eq(schema.swaps.tokenOut, addr)),
					gte(schema.swaps.createdAt, since),
				),
			)
			.groupBy(sql`DATE_TRUNC('day', ${schema.swaps.createdAt})`)
			.orderBy(sql`DATE_TRUNC('day', ${schema.swaps.createdAt}) ASC`);

		return rows.map((r) => ({ date: r.date, volume: Number(r.volume), swapCount: r.swapCount }));
	} catch (err) {
		console.error("[swaps] getSwapVolumeByToken failed:", err);
		return [];
	}
}

/**
 * Serializable shape of a SwapQuote — all bigints become decimal strings so
 * the result crosses the server-action boundary cleanly. A discriminated
 * union on `venue` distinguishes Uniswap v4 routes (with poolKey + sqrt price
 * metadata) from the enshrined-DEX route (no pool key needed).
 */
interface SerializedSwapQuoteBase {
	tokenIn: string;
	tokenOut: string;
	amountIn: string;
	forjaFee: string;
	amountInAfterFee: string;
	amountOut: string;
	minAmountOut: string;
	priceImpactBps: number;
}

export type SerializedSwapQuote =
	| (SerializedSwapQuoteBase & {
			venue: "v4";
			poolKey: {
				currency0: string;
				currency1: string;
				fee: number;
				tickSpacing: number;
				hooks: string;
			};
			zeroForOne: boolean;
			sqrtPriceLimitX96: string;
			sqrtPriceX96Before: string;
			sqrtPriceX96After: string;
	  })
	| (SerializedSwapQuoteBase & { venue: "enshrined" });

function serializeQuote(q: SwapQuote): SerializedSwapQuote {
	const base = {
		tokenIn: q.tokenIn,
		tokenOut: q.tokenOut,
		amountIn: q.amountIn.toString(),
		forjaFee: q.forjaFee.toString(),
		amountInAfterFee: q.amountInAfterFee.toString(),
		amountOut: q.amountOut.toString(),
		minAmountOut: q.minAmountOut.toString(),
		priceImpactBps: q.priceImpactBps,
	};
	if (q.venue === "enshrined") {
		return { ...base, venue: "enshrined" };
	}
	return {
		...base,
		venue: "v4",
		poolKey: { ...q.poolKey },
		zeroForOne: q.zeroForOne,
		sqrtPriceLimitX96: q.sqrtPriceLimitX96.toString(),
		sqrtPriceX96Before: q.sqrtPriceX96Before.toString(),
		sqrtPriceX96After: q.sqrtPriceX96After.toString(),
	};
}

export type SwapQuoteResult =
	| { quote: SerializedSwapQuote }
	| { reason: QuoteFailureReason | "invalid_input" | "rpc_error" };

/**
 * Off-chain swap quote. Probes standard v4 fee tiers and picks the pool with
 * the most output. Returns a reason code on failure so the UI can distinguish
 * "pool never existed" from "pool was drained" from "bad input".
 *
 * The estimate uses single-range constant-product math; the on-chain
 * `minAmountOut` floor (from `slippageBps`) protects users from real-world
 * tick crossings.
 */
export async function getSwapQuote(params: {
	tokenIn: string;
	tokenOut: string;
	amountIn: string;
	slippageBps: number;
}): Promise<SwapQuoteResult> {
	if (!isAddress(params.tokenIn) || !isAddress(params.tokenOut)) return { reason: "invalid_input" };
	if (params.tokenIn.toLowerCase() === params.tokenOut.toLowerCase())
		return { reason: "invalid_input" };

	let amountIn: bigint;
	try {
		amountIn = BigInt(params.amountIn);
	} catch {
		return { reason: "invalid_input" };
	}
	if (amountIn <= 0n) return { reason: "invalid_input" };
	if (params.slippageBps < 0 || params.slippageBps > 5_000) return { reason: "invalid_input" };

	try {
		const result = await getQuoteDetailed({
			client: indexerClient,
			tokenIn: params.tokenIn as Address,
			tokenOut: params.tokenOut as Address,
			amountIn,
			slippageBps: params.slippageBps,
		});
		if ("quote" in result) return { quote: serializeQuote(result.quote) };
		return { reason: result.reason };
	} catch (err) {
		console.error("[swaps] getSwapQuote failed:", err);
		return { reason: "rpc_error" };
	}
}

/**
 * Returns lowercased addresses of all tokens that have a discovered v4 pool
 * (as either currency0 or currency1). Used by the Token Picker to badge
 * pool-backed tokens without a per-token chain probe.
 */
export async function getSwappableTokens(): Promise<string[]> {
	try {
		const db = getDb();
		const rows = await db.execute<{ address: string }>(
			sql`
				SELECT DISTINCT addr AS address FROM (
					SELECT ${schema.v4Pools.currency0} AS addr FROM ${schema.v4Pools}
					UNION ALL
					SELECT ${schema.v4Pools.currency1} AS addr FROM ${schema.v4Pools}
				) t
			`,
		);
		return rows.map((r) => r.address);
	} catch (err) {
		console.error("[swaps] getSwappableTokens failed:", err);
		return [];
	}
}

/**
 * Fetch ERC-20 metadata (name, symbol, decimals) directly from chain. Used by
 * the Token Picker's "import by address" path for tokens that aren't in
 * token_hub_cache (e.g. non-TIP-20 ERC-20s that nonetheless have Uniswap v4
 * pools and should be tradeable).
 */
export async function getOnchainTokenMetadata(
	address: string,
): Promise<{ address: string; name: string; symbol: string; decimals: number } | null> {
	if (!isAddress(address)) return null;
	const erc20 = [
		{
			type: "function",
			name: "name",
			stateMutability: "view",
			inputs: [],
			outputs: [{ type: "string" }],
		},
		{
			type: "function",
			name: "symbol",
			stateMutability: "view",
			inputs: [],
			outputs: [{ type: "string" }],
		},
		{
			type: "function",
			name: "decimals",
			stateMutability: "view",
			inputs: [],
			outputs: [{ type: "uint8" }],
		},
	] as const;
	try {
		const [name, symbol, decimals] = await Promise.all([
			indexerClient.readContract({
				address: address as Address,
				abi: erc20,
				functionName: "name",
			}) as Promise<string>,
			indexerClient.readContract({
				address: address as Address,
				abi: erc20,
				functionName: "symbol",
			}) as Promise<string>,
			indexerClient.readContract({
				address: address as Address,
				abi: erc20,
				functionName: "decimals",
			}) as Promise<number>,
		]);
		return { address, name, symbol, decimals: Number(decimals) };
	} catch (err) {
		console.error("[swaps] getOnchainTokenMetadata failed:", err);
		return null;
	}
}

/**
 * Cheap pool-existence check. Used by Token Hub / detail pages to gate the
 * Swap CTA without computing a full quote.
 */
export async function checkSwapAvailable(tokenA: string, tokenB: string): Promise<boolean> {
	if (!isAddress(tokenA) || !isAddress(tokenB)) return false;
	if (tokenA.toLowerCase() === tokenB.toLowerCase()) return false;
	try {
		return await hasLiquidity(indexerClient, tokenA as Address, tokenB as Address);
	} catch (err) {
		console.error("[swaps] checkSwapAvailable failed:", err);
		return false;
	}
}

/**
 * Top traded tokens by swap count in the trailing window. Used to surface
 * "Popular pairs" on the swap landing page.
 */
export async function getTopSwappedTokens(
	limitCount = 10,
): Promise<Array<{ tokenAddress: string; swapCount: number }>> {
	try {
		const db = getDb();
		// Simple union of tokenIn + tokenOut counts; tokenIn weighted equally.
		const rows = await db.execute<{ token_address: string; swap_count: number }>(
			sql`
				SELECT addr AS token_address, COUNT(*)::int AS swap_count FROM (
					SELECT ${schema.swaps.tokenIn} AS addr FROM ${schema.swaps}
					UNION ALL
					SELECT ${schema.swaps.tokenOut} AS addr FROM ${schema.swaps}
				) t
				GROUP BY addr
				ORDER BY swap_count DESC
				LIMIT ${limitCount}
			`,
		);

		return rows.map((r) => ({ tokenAddress: r.token_address, swapCount: r.swap_count }));
	} catch (err) {
		console.error("[swaps] getTopSwappedTokens failed:", err);
		return [];
	}
}
