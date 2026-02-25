import report from "@/data/reports/ingestion-report.json";
import { ReportingDashboard } from "./reporting-dashboard";

export default function ReportingPage() {
  return <ReportingDashboard report={report} />;
}
