import "server-only";
import { type getDb, schema } from "@forja/db";
import type { Address, PublicClient } from "viem";
import { parseAbiItem } from "viem";
import { FORJA_SWAP_ROUTER_ADDRESS } from "../constants";
import { fetchBlockTimestamps } from "./utils";

const swapExecutedEvent = parseAbiItem(
	"event SwapExecuted(address indexed user, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut, uint256 feeAmount)",
);

const erc20DecimalsAbi = [
	{
		type: "function",
		name: "decimals",
		stateMutability: "view",
		inputs: [],
		outputs: [{ type: "uint8" }],
	},
] as const;

/**
 * Fetch `decimals()` for a set of unique token addresses, reusing results
 * across every swap row in the batch. Falls back to 6 on any revert (most
 * Tempo tokens are 6 — safer to approximate than to drop the row).
 */
async function fetchDecimalsBatch(
	client: PublicClient,
	addresses: Set<string>,
): Promise<Map<string, number>> {
	const out = new Map<string, number>();
	if (addresses.size === 0) return out;

	const addrList = Array.from(addresses);
	const results = await Promise.allSettled(
		addrList.map(
			(addr) =>
				client.readContract({
					address: addr as Address,
					abi: erc20DecimalsAbi,
					functionName: "decimals",
				}) as Promise<number>,
		),
	);

	addrList.forEach((addr, i) => {
		const r = results[i];
		out.set(addr, r?.status === "fulfilled" ? Number(r.value) : 6);
	});
	return out;
}

/**
 * Index ForjaSwapRouter `SwapExecuted` events into the `swaps` table.
 *
 * Idempotent on `(txHash, logIndex)`. Skips entirely when the router address
 * is unset (development env without a deploy yet).
 */
export async function indexSwapEvents(
	db: ReturnType<typeof getDb>,
	client: PublicClient,
	fromBlock: bigint,
	toBlock: bigint,
) {
	if (FORJA_SWAP_ROUTER_ADDRESS === "0x") return 0;

	const logs = await client.getLogs({
		address: FORJA_SWAP_ROUTER_ADDRESS,
		event: swapExecutedEvent,
		fromBlock,
		toBlock,
	});

	if (logs.length === 0) return 0;

	const blockTimestamps = await fetchBlockTimestamps(
		client,
		logs.map((l) => l.blockNumber),
	);

	// Collect every unique token address in this batch, read decimals once per
	// address, reuse across all rows. Keeps RPC pressure bounded even when a
	// single cron cycle surfaces hundreds of swaps.
	const tokenAddrs = new Set<string>();
	for (const log of logs) {
		const args = log.args as { tokenIn?: `0x${string}`; tokenOut?: `0x${string}` };
		if (args.tokenIn) tokenAddrs.add(args.tokenIn.toLowerCase());
		if (args.tokenOut) tokenAddrs.add(args.tokenOut.toLowerCase());
	}
	const decimalsByAddr = await fetchDecimalsBatch(client, tokenAddrs);

	const rows = logs
		.map((log) => {
			const args = log.args as {
				user?: `0x${string}`;
				tokenIn?: `0x${string}`;
				tokenOut?: `0x${string}`;
				amountIn?: bigint;
				amountOut?: bigint;
				feeAmount?: bigint;
			};
			if (!args.user || !args.tokenIn || !args.tokenOut) return null;
			const tokenIn = args.tokenIn.toLowerCase();
			const tokenOut = args.tokenOut.toLowerCase();
			return {
				txHash: log.transactionHash ?? "",
				logIndex: Number(log.logIndex ?? 0),
				blockNumber: Number(log.blockNumber),
				userAddress: args.user.toLowerCase(),
				tokenIn,
				tokenOut,
				amountIn: (args.amountIn ?? 0n).toString(),
				amountOut: (args.amountOut ?? 0n).toString(),
				feeAmount: (args.feeAmount ?? 0n).toString(),
				tokenInDecimals: decimalsByAddr.get(tokenIn) ?? 6,
				tokenOutDecimals: decimalsByAddr.get(tokenOut) ?? 6,
				createdAt: blockTimestamps.get(log.blockNumber) ?? new Date(),
			};
		})
		.filter((r): r is NonNullable<typeof r> => r !== null);

	if (rows.length === 0) return 0;

	await db
		.insert(schema.swaps)
		.values(rows)
		.onConflictDoNothing({
			target: [schema.swaps.txHash, schema.swaps.logIndex],
		});

	return rows.length;
}
