/** The Hub's authenticated endpoint. A public listing ignores a bogus bearer. */
export const AUTH_CHECK_URL = "https://huggingface.co/api/whoami-v2";

export type AuthResult = "ok" | "rejected" | "other";

export function authResult(status: number): AuthResult {
  if (status === 200) return "ok";
  if (status === 401 || status === 403) return "rejected";
  return "other";
}

export type TokenMode = "token" | "anonymous" | "retry";

/**
 * What a refresh should do with a token whose auth check returned `status`.
 *
 * A rejected token must not freeze the dataset: most of a warm refresh needs
 * no auth at all (cached cards, public listings), and the coverage guard still
 * refuses to publish a shrunken index. So a dead token means "crawl
 * anonymously, loudly", not "serve month-old data". Anything inconclusive
 * (throttling, a Hub 5xx) is retried first by the caller.
 */
export function tokenModeFor(status: number): TokenMode {
  const verdict = authResult(status);
  if (verdict === "ok") return "token";
  if (verdict === "rejected") return "anonymous";
  return "retry";
}
