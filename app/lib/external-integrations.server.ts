import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function key() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw new Error("APP_ENCRYPTION_KEY must be a 32-byte hex value.");
  return Buffer.from(raw, "hex");
}
export function encryptIntegrationSecret(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `enc:v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${encrypted.toString("hex")}`;
}
export function decryptIntegrationSecret(value: string) {
  const [, version, iv, tag, data] = value.split(":");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Stored integration credential has an unsupported format.");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(data, "hex")), decipher.final()]).toString("utf8");
}
export function plaidBaseUrl() {
  const env = (process.env.PLAID_ENV || "sandbox").toLowerCase();
  if (!["sandbox", "development", "production"].includes(env)) throw new Error("PLAID_ENV must be sandbox, development or production.");
  return env === "production" ? "https://production.plaid.com" : `https://${env}.plaid.com`;
}
