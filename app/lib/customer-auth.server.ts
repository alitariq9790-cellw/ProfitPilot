import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import prisma from "../db.server";

const COOKIE_NAME = "pp_customer_session";
const SESSION_SECONDS = 60 * 60 * 24 * 30;

function signingKey() {
  const key = process.env.PROFITPILOT_AUTH_SECRET || process.env.SHOPIFY_API_SECRET;
  if (!key) throw new Error("Customer authentication signing key is not configured.");
  return key;
}

function sign(value: string) {
  return createHmac("sha256", signingKey()).update(value).digest("hex");
}

export function hashCustomerPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyCustomerPassword(password: string, stored: string) {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(expectedHex)) return false;
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function customerSessionCookie(userId: string) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const payload = `${userId}.${expires}`;
  const value = `${payload}.${sign(payload)}`;
  return `${COOKIE_NAME}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}`;
}

export function clearCustomerSessionCookie() {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export async function getCustomerUser(request: Request) {
  const rawCookie = request.headers.get("Cookie") || "";
  const pair = rawCookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (!pair) return null;
  const value = pair.slice(COOKIE_NAME.length + 1);
  const pieces = value.split(".");
  if (pieces.length !== 3) return null;
  const [userId, expiresText, supplied] = pieces;
  const expires = Number(expiresText);
  if (!userId || !Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) return null;
  let expected: Buffer;
  try { expected = Buffer.from(sign(`${userId}.${expiresText}`), "hex"); } catch { return null; }
  const actual = Buffer.from(supplied, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  return prisma.profitPilotUser.findUnique({
    where: { id: userId },
    select: { id: true, email: true, firstName: true, lastName: true },
  });
}

export async function requireActiveCustomer(request: Request) {
  const user = await getCustomerUser(request);
  if (!user) return { user: null, subscription: null };
  const subscription = await prisma.billingSubscription.findFirst({
    where: {
      userId: user.id,
      status: { in: ["ACTIVE", "TRIALING"] },
      OR: [{ manualExpiresAt: null }, { manualExpiresAt: { gt: new Date() } }],
    },
    orderBy: { activatedAt: "desc" },
    select: { id: true, planCode: true, status: true },
  });
  return { user, subscription };
}
