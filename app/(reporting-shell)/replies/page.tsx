import { ReportingPage } from "@/app/reporting/reporting-page";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default function RepliesReportingPage() {
  return <ReportingPage initialTab="replies" />;
}
