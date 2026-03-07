import { ReportingPage } from "@/app/reporting/reporting-page";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default function PollingReportingPage() {
  return <ReportingPage initialTab="polling" />;
}
