import { Suspense } from "react";
import { ReportingDashboardData, type ReportRouteTab } from "./render-page";
import { ReportingDashboardSkeleton } from "./reporting-skeleton";

export function ReportingPage({ initialTab }: { initialTab: ReportRouteTab }) {
  return (
    <Suspense fallback={<ReportingDashboardSkeleton initialTab={initialTab} />}>
      <ReportingDashboardData initialTab={initialTab} />
    </Suspense>
  );
}
