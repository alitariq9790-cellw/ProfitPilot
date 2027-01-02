import assert from "node:assert/strict";
import { createStoreLinkInvite, hashStoreLinkToken, isStoreLinkInviteUsable, normalizeShopDomain } from "../app/lib/store-linking.server.ts";

const now = Date.UTC(2026, 11, 24);
const invite = createStoreLinkInvite(now);
assert.equal(invite.token.length, 32);
assert.equal(invite.tokenHash, hashStoreLinkToken(invite.token));
const base = { token: invite.token, storedHash: invite.tokenHash, expiresAt: invite.expiresAt, consumedAt: null };
assert.equal(isStoreLinkInviteUsable(base, now), true);
assert.equal(isStoreLinkInviteUsable({ ...base, consumedAt: new Date(now) }, now), false);
assert.equal(isStoreLinkInviteUsable(base, now + 15 * 60 * 1000), false);
assert.equal(isStoreLinkInviteUsable({ ...base, token: "wrong-token" }, now), false);
assert.equal(normalizeShopDomain(" HTTPS://Store-A.myshopify.com/ "), "store-a.myshopify.com");
assert.throws(() => normalizeShopDomain("attacker.example.com"));
console.log("Store linking security helper tests passed.");
