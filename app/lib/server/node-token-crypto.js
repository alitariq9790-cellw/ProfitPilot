import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function keyFromHex(hex, variableName) {
  if (typeof hex !== "string" || !/^[a-f0-9]{64}$/i.test(hex)) {
    throw new Error(`${variableName} must be a 32-byte hex value.`);
  }
  return Buffer.from(hex, "hex");
}

export function encryptAes256Gcm(value, keyHex, { prefix = "" , variableName = "ENCRYPTION_KEY" } = {}) {
  if (typeof value !== "string") throw new TypeError("Secret value must be a string.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFromHex(keyHex, variableName), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const parts = [iv.toString("hex"), cipher.getAuthTag().toString("hex"), ciphertext.toString("hex")];
  return prefix ? `${prefix}${parts.join(":")}` : parts.join(":");
}

export function decryptAes256Gcm(value, keyHex, { prefix = "", variableName = "ENCRYPTION_KEY" } = {}) {
  if (typeof value !== "string" || (prefix && !value.startsWith(prefix))) {
    throw new Error("Encrypted secret has an unsupported format.");
  }
  const raw = prefix ? value.slice(prefix.length) : value;
  const parts = raw.split(":");
  if (parts.length !== 3 || !/^[a-f0-9]{24}$/i.test(parts[0]) || !/^[a-f0-9]{32}$/i.test(parts[1]) || !/^(?:[a-f0-9]{2})*$/i.test(parts[2])) {
    throw new Error("Malformed encrypted secret.");
  }
  const [ivHex, tagHex, ciphertextHex] = parts;
  const decipher = createDecipheriv("aes-256-gcm", keyFromHex(keyHex, variableName), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextHex, "hex")), decipher.final()]).toString("utf8");
}
