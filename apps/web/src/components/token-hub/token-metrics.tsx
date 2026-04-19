"use client";

import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useMemo } from "react";
import { getTokenDailyStats, type TokenDailyStatRow } from "@/actions/token-hub";
import { Skeleton } from "@/components/ui/skeleton";

const Area = dynamic(() => import("recharts").then((m) => m.Area), { ssr: false });
const AreaChart = dynamic(() => import("recharts").then((m) => m.AreaChart), { ssr: false });
const Line = dynamic(() => import("recharts").then((m) => m.Line), { ssr: false });
const LineChart = dynamic(() => import("recharts").then((m) => m.LineChart), { ssr: false });
const ResponsiveContainer = dynamic(() => import("recharts").then((m) => m.ResponsiveContainer), {
	ssr: false,
});
const Tooltip = dynamic(() => import("recharts").then((m) => m.Tooltip), { ssr: false });
const XAxis = dynamic(() => import("recharts").then((m) => m.XAxis), { ssr: false });
const YAxis = dynamic(() => import("recharts").then((m) => m.YAxis), { ssr: false });

interface Props {
	tokenAddress: string;
	days?: number;
}

function formatDateShort(d: Date | string): string {
	const date = typeof d === "string" ? new Date(d) : d;
	return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatNumber(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return n.toLocaleString();
}

interface MetricStat {
	label: string;
	value: number;
	delta: number | null;
	color: string;
}

function computeMetricStats(rows: TokenDailyStatRow[]) {
	const last = rows[rows.length - 1];
	if (!last) return null;
	const prev = rows.length >= 8 ? rows[rows.length - 8] : null;

	const totalTransfers = rows.reduce((a, r) => a + r.transferCount, 0);
	const prevWeekTransfers = rows
		.slice(0, Math.max(0, rows.length - 7))
		.reduce((a, r) => a + r.transferCount, 0);
	const lastWeekTransfers = rows.slice(-7).reduce((a, r) => a + r.transferCount, 0);
	const transferDelta =
		prevWeekTransfers > 0
			? ((lastWeekTransfers - prevWeekTransfers) / prevWeekTransfers) * 100
			: null;

	const holderDelta = prev
		? ((last.holderCount - prev.holderCount) / Math.max(prev.holderCount, 1)) * 100
		: null;

	const lastActive = last.uniqueSenders + last.uniqueReceivers;
	const prevActive = prev ? prev.uniqueSenders + prev.uniqueReceivers : 0;
	const activeDelta = prevActive > 0 ? ((lastActive - prevActive) / prevActive) * 100 : null;

	return {
		holders: { label: "Holders", value: last.holderCount, delta: holderDelta, color: "#4ade80" },
		transfers: {
			label: "Transfers · 30d",
			value: totalTransfers,
			delta: transferDelta,
			color: "#a78bfa",
		},
		active: {
			label: "Active wallets · today",
			value: lastActive,
			delta: activeDelta,
			color: "#22d3ee",
		},
	};
}

function MetricTile({ stat }: { stat: MetricStat }) {
	const hasDelta = stat.delta !== null;
	const deltaColor = stat.delta === null ? "" : stat.delta > 0 ? "text-green" : "text-ember";
	return (
		<div className="rounded-2xl border border-border-hair bg-bg-elevated p-5">
			<div className="font-mono text-[10px] uppercase tracking-[0.14em] text-text-tertiary">
				{stat.label}
			</div>
			<div className="mt-2 flex items-baseline gap-3">
				<div
					className="font-display text-[28px] leading-none tracking-[-0.02em]"
					style={{ color: stat.color }}
				>
					{formatNumber(stat.value)}
				</div>
				{hasDelta && (
					<div className={`font-mono text-[11px] ${deltaColor}`}>
						{stat.delta !== null && stat.delta >= 0 ? "↑" : "↓"}{" "}
						{Math.abs(stat.delta ?? 0).toFixed(1)}%
					</div>
				)}
			</div>
			<div className="mt-0.5 font-mono text-[10px] text-text-tertiary">
				{stat.label === "Transfers · 30d" ? "vs. prior window" : "7d change"}
			</div>
		</div>
	);
}

interface ChartCardProps {
	title: string;
	color: string;
	gradientId: string;
	dataKey: "transferCount" | "holderCount" | "activeWallets";
	rows: TokenDailyStatRow[];
	unit: string;
	variant?: "area" | "line";
}

function ChartCard({
	title,
	color,
	gradientId,
	dataKey,
	rows,
	unit,
	variant = "area",
}: ChartCardProps) {
	const chartData = useMemo(
		() =>
			rows.map((r) => ({
				date: formatDateShort(r.date),
				value: dataKey === "activeWallets" ? r.uniqueSenders + r.uniqueReceivers : r[dataKey],
			})),
		[rows, dataKey],
	);
	const hasEnoughData = chartData.length >= 2;

	return (
		<div className="rounded-2xl border border-border-hair bg-bg-elevated p-5">
			<div className="mb-4 flex items-center justify-between">
				<div className="font-mono text-[10px] uppercase tracking-[0.14em] text-text-tertiary">
					{title}
				</div>
				<div
					className="size-1.5 rounded-full"
					style={{ background: color, boxShadow: `0 0 6px ${color}` }}
				/>
			</div>
			{!hasEnoughData ? (
				<div className="flex h-[180px] items-center justify-center">
					<p className="max-w-sm text-center text-[12px] text-text-tertiary">
						Not enough data yet. Chart fills in as the token accrues activity.
					</p>
				</div>
			) : (
				<div className="h-[180px]">
					<ResponsiveContainer width="100%" height="100%">
						{variant === "area" ? (
							<AreaChart data={chartData} margin={{ top: 5, right: 5, bottom: 5, left: 5 }}>
								<defs>
									<linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
										<stop offset="0%" stopColor={color} stopOpacity={0.4} />
										<stop offset="100%" stopColor={color} stopOpacity={0.05} />
									</linearGradient>
								</defs>
								<XAxis
									dataKey="date"
									tick={{ fill: "#7a7e93", fontSize: 10 }}
									tickLine={false}
									axisLine={{ stroke: "rgba(255,255,255,0.06)" }}
									interval="preserveStartEnd"
									minTickGap={30}
								/>
								<YAxis
									tick={{ fill: "#7a7e93", fontSize: 10 }}
									tickLine={false}
									axisLine={false}
									width={36}
									allowDecimals={false}
									tickFormatter={formatNumber}
								/>
								<Tooltip
									content={({ payload, label }) => {
										if (!payload?.[0]) return null;
										const value = payload[0].value as number;
										return (
											<div className="rounded-xl border border-border-subtle bg-bg-elevated px-3 py-2 font-mono text-[11px] shadow-lg">
												<p className="text-text-tertiary">{label}</p>
												<p className="mt-0.5" style={{ color }}>
													{formatNumber(value)} {unit}
												</p>
											</div>
										);
									}}
								/>
								<Area
									type="monotone"
									dataKey="value"
									stroke={color}
									strokeWidth={2}
									fill={`url(#${gradientId})`}
									dot={false}
									animationDuration={500}
								/>
							</AreaChart>
						) : (
							<LineChart data={chartData} margin={{ top: 5, right: 5, bottom: 5, left: 5 }}>
								<XAxis
									dataKey="date"
									tick={{ fill: "#7a7e93", fontSize: 10 }}
									tickLine={false}
									axisLine={{ stroke: "rgba(255,255,255,0.06)" }}
									interval="preserveStartEnd"
									minTickGap={30}
								/>
								<YAxis
									tick={{ fill: "#7a7e93", fontSize: 10 }}
									tickLine={false}
									axisLine={false}
									width={36}
									allowDecimals={false}
									tickFormatter={formatNumber}
								/>
								<Tooltip
									content={({ payload, label }) => {
										if (!payload?.[0]) return null;
										const value = payload[0].value as number;
										return (
											<div className="rounded-xl border border-border-subtle bg-bg-elevated px-3 py-2 font-mono text-[11px] shadow-lg">
												<p className="text-text-tertiary">{label}</p>
												<p className="mt-0.5" style={{ color }}>
													{formatNumber(value)} {unit}
												</p>
											</div>
										);
									}}
								/>
								<Line
									type="monotone"
									dataKey="value"
									stroke={color}
									strokeWidth={2}
									dot={false}
									animationDuration={500}
								/>
							</LineChart>
						)}
					</ResponsiveContainer>
				</div>
			)}
		</div>
	);
}

export function TokenMetrics({ tokenAddress, days = 30 }: Props) {
	const { data, isLoading } = useQuery({
		queryKey: ["token-daily-stats", tokenAddress, days],
		queryFn: () => getTokenDailyStats(tokenAddress, days),
		staleTime: 5 * 60_000,
	});

	const rows = data ?? [];
	const stats = computeMetricStats(rows);

	if (isLoading) {
		return (
			<div className="space-y-4">
				<div className="grid gap-3 sm:grid-cols-3">
					<Skeleton className="h-24 rounded-2xl" />
					<Skeleton className="h-24 rounded-2xl" />
					<Skeleton className="h-24 rounded-2xl" />
				</div>
				<div className="grid gap-4 lg:grid-cols-2">
					<Skeleton className="h-[240px] rounded-2xl" />
					<Skeleton className="h-[240px] rounded-2xl" />
				</div>
			</div>
		);
	}

	return (
		<div className="space-y-4">
			{stats && (
				<div className="grid gap-3 sm:grid-cols-3">
					<MetricTile stat={stats.holders} />
					<MetricTile stat={stats.transfers} />
					<MetricTile stat={stats.active} />
				</div>
			)}

			<div className="grid gap-4 lg:grid-cols-2">
				<ChartCard
					title={`Transfer activity · ${days}d`}
					color="#a78bfa"
					gradientId="transfersGrad"
					dataKey="transferCount"
					rows={rows}
					unit="transfers"
					variant="area"
				/>
				<ChartCard
					title={`Holder growth · ${days}d`}
					color="#4ade80"
					gradientId="holdersGrad"
					dataKey="holderCount"
					rows={rows}
					unit="holders"
					variant="line"
				/>
				<ChartCard
					title={`Active wallets · ${days}d`}
					color="#22d3ee"
					gradientId="activeGrad"
					dataKey="activeWallets"
					rows={rows}
					unit="wallets/day"
					variant="area"
				/>
			</div>
		</div>
	);
}
