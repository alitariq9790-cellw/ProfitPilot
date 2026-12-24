import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const STORE_LINK_INVITE_TTL_MS = 15 * 60 * 1000;

  const normalized = shop.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(normalized)) {
  if (!/^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$/.test(normalized)) {
    throw new Error("A valid Shopify myshopify.com domain is required.");
  }
  return normalized;
}

export function createStoreLinkInvite(now = Date.now()) {
  const token = randomBytes(24).toString("base64url");
  return {
    token,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt: new Date(now + STORE_LINK_INVITE_TTL_MS),
  };
}

export function hashStoreLinkToken(token: string): string {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(token)) {
    throw new Error("Invalid store-link invitation.");
  }
  return createHash("sha256").update(token).digest("hex");
}

export function isStoreLinkInviteUsable(input: {
  token: string;
  storedHash: string;
  expiresAt: Date;
  consumedAt: Date | null;
}, now = Date.now()): boolean {
  let candidate: string;
  try { candidate = hashStoreLinkToken(input.token); } catch { return false; }
  const expected = Buffer.from(input.storedHash, "hex");
  const actual = Buffer.from(candidate, "hex");
  return expected.length === actual.length &&
    timingSafeEqual(expected, actual) &&
    input.consumedAt === null &&
    input.expiresAt.getTime() > now;
}
