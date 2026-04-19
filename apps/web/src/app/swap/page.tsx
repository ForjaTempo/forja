import { Suspense } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { SwapClient } from "@/components/swap/swap-client";
import { Skeleton } from "@/components/ui/skeleton";

function SwapSkeleton() {
	return (
		<div className="py-16 sm:py-20 lg:py-24">
			<div className="space-y-10">
				<div className="space-y-5">
					<Skeleton className="h-7 w-64 rounded-full" />
					<Skeleton className="h-20 w-full max-w-xl rounded-2xl" />
					<Skeleton className="h-6 w-full max-w-md rounded" />
				</div>
				<div className="mx-auto grid w-full max-w-[920px] gap-4 lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)]">
					<Skeleton className="h-[480px] rounded-3xl" />
					<div className="space-y-4">
						<Skeleton className="h-48 rounded-3xl" />
						<Skeleton className="h-40 rounded-3xl" />
					</div>
				</div>
			</div>
		</div>
	);
}

export default function SwapPage() {
	return (
		<PageContainer className="py-8 sm:py-12">
			<Suspense fallback={<SwapSkeleton />}>
				<SwapClient />
			</Suspense>
		</PageContainer>
	);
}
