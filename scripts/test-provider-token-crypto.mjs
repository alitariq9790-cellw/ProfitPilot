import assert from "node:assert/strict";
import { createCipheriv, randomBytes, webcrypto } from "node:crypto";
import { decryptAdsToken, encryptAdsToken } from "../app/lib/server/provider-token-crypto.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const key = randomBytes(32);
const keyHex = key.toString("hex");
const plaintext = "ads-provider-refresh-token";

const encrypted = await encryptAdsToken(plaintext, keyHex);
assert.match(encrypted, /^[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]*$/i);
assert.equal(await decryptAdsToken(encrypted, keyHex), plaintext);

// Verify the Web Crypto decryptor reads values produced by the previous Node backend.
const iv = randomBytes(12);
const cipher = createCipheriv("aes-256-gcm", key, iv);
const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
const legacy = [iv.toString("hex"), cipher.getAuthTag().toString("hex"), ciphertext.toString("hex")].join(":");
assert.equal(await decryptAdsToken(legacy, keyHex), plaintext);

await assert.rejects(() => decryptAdsToken(encrypted, randomBytes(32).toString("hex")));
await assert.rejects(() => decryptAdsToken("bad-format", keyHex));
console.log("Ads token crypto tests passed: legacy format compatibility and key rejection.");
