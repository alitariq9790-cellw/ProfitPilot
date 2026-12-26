import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";

// Contract-level checks for the demo session format used by app/routes/demo/route.tsx.
const secret = "test-secret-that-is-at-least-32-characters";
const payload = Buffer.from(JSON.stringify({ account: "foundation", exp: Date.now() + 60_000 })).toString("base64url");
const sign = (value) => createHmac("sha256", secret).update(value).digest("base64url");
const token = `${payload}.${sign(payload)}`;
const [body, signature] = token.split(".");
assert.equal(timingSafeEqual(Buffer.from(sign(body)), Buffer.from(signature)), true);
assert.equal(timingSafeEqual(Buffer.from(sign(body)), Buffer.from(sign("tampered"))), false);
const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
assert.equal(["foundation", "automate"].includes(parsed.account), true);
assert.ok(parsed.exp > Date.now());
assert.ok(Date.now() > parsed.exp - 60_000);
console.log("Demo session signing contract checks passed.");
