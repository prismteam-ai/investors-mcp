import { createGateway, type GatewayProvider } from "@ai-sdk/gateway";

function normalizeEnv(value: string | undefined): string {
  return String(value || "").trim();
}

function hasVercelOidcContext(): boolean {
  return Boolean(
    normalizeEnv(process.env.VERCEL_OIDC_TOKEN) ||
      normalizeEnv(process.env.VERCEL) ||
      normalizeEnv(process.env.VERCEL_ENV) ||
      normalizeEnv(process.env.VERCEL_URL)
  );
}

/**
 * Create an AI Gateway client with stable auth precedence:
 * 1) In Vercel/OIDC contexts, prefer OIDC and ignore potentially stale API keys.
 * 2) Outside Vercel, use AI_GATEWAY_API_KEY when provided.
 * 3) Otherwise fall back to default provider resolution.
 */
export function createPreferredGateway(): GatewayProvider {
  const apiKey = normalizeEnv(process.env.AI_GATEWAY_API_KEY);

  if (apiKey && hasVercelOidcContext()) {
    // Prevent an invalid API key from shadowing valid OIDC auth in runtime.
    delete process.env.AI_GATEWAY_API_KEY;
    return createGateway();
  }

  if (apiKey) {
    return createGateway({ apiKey });
  }

  return createGateway();
}

