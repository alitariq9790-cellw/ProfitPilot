import assert from "node:assert/strict";
import { resolveAttributionClientIp } from "../app/lib/attribution-ingestion.server.ts";

assert.equal(resolveAttributionClientIp(new Headers()), null);
assert.equal(resolveAttributionClientIp(new Headers({ "cf-connecting-ip": "203.0.113.8" })), "203.0.113.8");
assert.equal(resolveAttributionClientIp(new Headers({ "x-real-ip": "2001:db8::1" })), "2001:db8::1");
assert.equal(resolveAttributionClientIp(new Headers({ "cf-connecting-ip": "not-an-ip", "x-real-ip": "198.51.100.4" })), "198.51.100.4");
assert.equal(resolveAttributionClientIp(new Headers({ "x-forwarded-for": "203.0.113.8" })), null);
assert.equal(resolveAttributionClientIp(new Headers({ "cf-connecting-ip": "203.0.113.8, 198.51.100.2" })), null);
console.log("Attribution ingestion rate-limit source tests passed.");
