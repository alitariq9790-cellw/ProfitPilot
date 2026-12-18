import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { decryptAes256Gcm, encryptAes256Gcm } from "../app/lib/server/node-token-crypto.js";

const key = randomBytes(32).toString("hex");
const text = "provider-token";
for (const prefix of ["", "enc:v1:"]) {
  const encrypted = encryptAes256Gcm(text, key, { prefix });
  assert.equal(decryptAes256Gcm(encrypted, key, { prefix }), text);
  await assert.rejects(async () => decryptAes256Gcm(encrypted, randomBytes(32).toString("hex"), { prefix }));
}
console.log("Node token crypto tests passed.");
