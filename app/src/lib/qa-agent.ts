// Pure helpers for the automated-QA agent login (monitoring the production purchase flow).
// The agent mints a one-time token (sha256 hash + short expiry in qa_agent_tokens, service
// role only); /api/qa/agent-login burns it on first use and signs into the synthetic QA
// brand account only — never a real user. Pure (unit-tested), no framework imports.

export interface QaAgentEnv {
  QA_AGENT_LOGIN?: string;
}

// Kill switch: the route exists unless QA_AGENT_LOGIN=off (tokens are mintable only with the
// service role, so the route is inert for anyone else either way).
export function qaAgentLoginEnabled(env: QaAgentEnv): boolean {
  return env.QA_AGENT_LOGIN !== "off";
}

// Raw tokens shorter than this are rejected before the database is even asked
export const QA_TOKEN_MIN_LENGTH = 32;

export function isPlausibleToken(token: unknown): token is string {
  return typeof token === "string" && token.length >= QA_TOKEN_MIN_LENGTH && token.length <= 200;
}

export interface QaTokenRow {
  expires_at?: string | null;
  used_at?: string | null;
}

// A token row is usable while it was never used and has not expired
export function tokenRowUsable(row: QaTokenRow | null | undefined, now: Date = new Date()): boolean {
  if (!row || row.used_at) return false;
  if (typeof row.expires_at !== "string") return false;
  const expires = Date.parse(row.expires_at);
  return Number.isFinite(expires) && expires > now.getTime();
}

// Internal paths only: "/brand/billing" is fine, "https://evil" and "//evil" are not
export function safeInternalPath(next: unknown, fallback: string): string {
  if (typeof next !== "string" || next.length === 0) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || next.includes("://")) return fallback;
  return next;
}
