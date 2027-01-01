import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(scryptCallback);
const COOKIE = "vexomera_account";
const SESSION_SECONDS = 60 * 60 * 24 * 14;
function secret() {
  const key = process.env.APP_ENCRYPTION_KEY;
  if (!key || !/^[a-f0-9]{64}$/i.test(key)) throw new Error("Account authentication is not configured.");
  return Buffer.from(key, "hex");
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}
export async function verifyPassword(password: string, encoded: string) {
  const [scheme, saltHex, hashHex] = encoded.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
function signature(value: string) { return createHmac("sha256", secret()).update(value).digest("hex"); }
export function createAccountCookie(accountId: string) {
  const payload = Buffer.from(JSON.stringify({ sub: accountId, exp: Math.floor(Date.now()/1000)+SESSION_SECONDS })).toString("base64url");
  return `${COOKIE}=${payload}.${signature(payload)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_SECONDS}`;
}
export function readAccountCookie(request: Request) {
  const raw = request.headers.get("Cookie") || "";
  const match = raw.match(/(?:^|;\s*)vexomera_account=([^;]+)/);
  if (!match) return null;
  const [payload, supplied] = match[1].split(".");
  if (!payload || !supplied) return null;
  const expected = Buffer.from(signature(payload), "hex"), actual = Buffer.from(supplied, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as {sub?:string;exp?:number};
    return data.sub && data.exp && data.exp > Math.floor(Date.now()/1000) ? data.sub : null;
  } catch { return null; }
}
export function clearAccountCookie() { return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`; }