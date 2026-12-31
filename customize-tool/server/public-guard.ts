/**
 * Who may use the public (no sign-in) endpoints: the caller's real address and the shops' own pages.
 *
 * CT_ALLOWED_ORIGINS   comma list of page origins, `*` allowed inside one, e.g.
 *                      https://mystore.com,https://*-77656817818.shopifypreview.com (previews of that shop only).
 *                      Unset = any page. A browser cannot fake Origin, so a site that copied the storefront code is
 *                      refused; a script can fake it — the daily caps (ai-styles.ts) are what stops that one.
 * CT_ORIGIN_MODE=log   refuse nothing yet, only count and log what would be refused.
 */

import { isIP } from "node:net";

const isPrivate = (ip: string) =>
  /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || /^(::1$|f[cd]|fe80:)/i.test(ip);

/**
 * The caller's address. Every proxy of ours appends the address it saw to X-Forwarded-For, so only the right end can
 * be trusted: the last public address is the one that reached our first proxy; anything before it was typed by the
 * caller (until 2027-01-01 the first entry was read — a made-up one dodged every per-address cap).
 */
export function clientIp(headers: Headers): string {
  const chain = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim().replace(/^::ffff:/i, ""))
    .filter((s) => isIP(s) !== 0);
  const outside = chain.filter((s) => !isPrivate(s)).at(-1);
  return outside ?? chain.at(-1) ?? headers.get("x-real-ip") ?? "unknown";
}

function allowedPatterns(): RegExp[] {
  return (process.env.CT_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean)
    .map((o) => new RegExp(`^${o.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9-]*")}$`, "i"));
}

const DAY_MS = 86_400_000;
const strangers = new Map<string, { count: number; at: number }>();

/** `what` names the endpoint in the log. */
export function originAllowed(origin: string | null, what: string): boolean {
  const list = allowedPatterns();
  if (!list.length || (origin !== null && list.some((p) => p.test(origin.replace(/\/$/, ""))))) return true;
  const logOnly = process.env.CT_ORIGIN_MODE?.trim().toLowerCase() === "log";
  const name = (origin ?? "none").slice(0, 120);
  const seen = strangers.get(name);
  const count = seen && Date.now() - seen.at < DAY_MS ? seen.count + 1 : 1;
  if (strangers.size > 500) strangers.clear();
  strangers.set(name, { count, at: count === 1 ? Date.now() : (seen?.at ?? Date.now()) });
  // First of the day, then every 50th: a flood must not fill the log.
  if (count === 1 || count % 50 === 0) console.warn(`[ct] origin ${logOnly ? "would be refused" : "refused"} (${what}): ${JSON.stringify(name)} ×${count}`);
  return logOnly;
}

/** Calls from pages that are not ours, last day (this process), for the health check. */
export function strangerCalls(): number {
  let n = 0;
  for (const s of strangers.values()) if (Date.now() - s.at < DAY_MS) n += s.count;
  return n;
}
