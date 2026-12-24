import { isIP } from "node:net";

/**
 * Return a usable client address only from headers supplied by a trusted
 * reverse proxy. If the hosting platform does not expose one, callers should
 * rely on the per-store limit instead of grouping every visitor as "unknown".
 */
export function resolveAttributionClientIp(headers: Headers): string | null {
  for (const name of ["cf-connecting-ip", "x-real-ip"]) {
    const candidate = headers.get(name)?.trim();
    if (candidate && isIP(candidate)) return candidate;
  }
  return null;
}
