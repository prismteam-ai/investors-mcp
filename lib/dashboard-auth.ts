import { getServerSession } from "next-auth";
import { isAutomationAuthorized } from "@/lib/automation/auth";
import { authOptions, isAllowedGoogleAccount } from "@/lib/auth";

export async function isDashboardSessionAuthorized(): Promise<boolean> {
  const session = await getServerSession(authOptions);
  const email = String(session?.user?.email || "").trim().toLowerCase();
  const hostedDomain = String(
    (session as typeof session & { hostedDomain?: string })?.hostedDomain || ""
  )
    .trim()
    .toLowerCase();

  return isAllowedGoogleAccount({ email, hd: hostedDomain });
}

export async function isDashboardAdminAuthorized(req: Request): Promise<boolean> {
  if (isAutomationAuthorized(req)) return true;
  return isDashboardSessionAuthorized();
}
