import report from "@/ingestion-report.json";
import { ReportingDashboard } from "./reporting-dashboard";

export default function ReportingPage() {
  return <ReportingDashboard report={report} />;
}
