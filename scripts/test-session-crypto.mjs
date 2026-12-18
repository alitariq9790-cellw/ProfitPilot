import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { webcrypto } from "node:crypto";
import { decryptSecret, encryptSecret } from "../app/lib/server/crypto.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const key = randomBytes(32).toString("hex");
const plaintext = "shopify-access-token-test-value";

const encrypted = await encryptSecret(plaintext, key);
assert.match(encrypted, /^enc:v1:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]*$/i);
assert.equal(await decryptSecret(encrypted, key), plaintext);
assert.equal(await encryptSecret(encrypted, key), encrypted);

// Verify backward compatibility with the exact Node AES-256-GCM layout
// used by the existing TypeScript database module.
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
const legacyValue = `enc:v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${ciphertext.toString("hex")}`;
assert.equal(await decryptSecret(legacyValue, key), plaintext);

await assert.rejects(() => decryptSecret(encrypted, randomBytes(32).toString("hex")));
await assert.rejects(() => decryptSecret("not-encrypted", key));

console.log("Session crypto tests passed: Web Crypto round-trip, legacy Node format, and tamper/key rejection.");
