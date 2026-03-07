export function getAutomationAuthToken(req: Request): string {
  const authHeader = req.headers.get("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return (req.headers.get("x-automation-token") || "").trim();
}

export function isAutomationAuthorized(req: Request): boolean {
  const expectedTokens = [process.env.AUTOMATION_TRIGGER_TOKEN, process.env.CRON_SECRET]
    .filter((value): value is string => !!value && value.trim().length > 0)
    .map((value) => value.trim());

  if (expectedTokens.length === 0) {
    return process.env.NODE_ENV !== "production";
  }

  const provided = getAutomationAuthToken(req);
  if (!provided) return false;
  return expectedTokens.some((token) => token === provided);
}
