import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const manifest = await readFile(new URL("../extensions/profitpilot-attribution/shopify.extension.toml", import.meta.url), "utf8");
const source = await readFile(new URL("../extensions/profitpilot-attribution/src/index.js", import.meta.url), "utf8");
const installRoute = await readFile(new URL("../app/routes/app.pixel.tsx", import.meta.url), "utf8");
const extensionPackage = JSON.parse(await readFile(new URL("../extensions/profitpilot-attribution/package.json", import.meta.url), "utf8"));

assert.match(manifest, /type = "web_pixel_extension"/);
assert.match(manifest, /runtime_context = "strict"/);
const uidMatch = manifest.match(/^uid = "([^"]+)"$/m);
assert.ok(!uidMatch || /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{20}$/i.test(uidMatch[1]), "extension UID must be Shopify-generated or left for Shopify CLI to generate");
assert.match(manifest, /analytics = true/);
assert.match(manifest, /marketing = true/);
assert.match(manifest, /sale_of_data = "disabled"/);
assert.match(manifest, /\[settings\.fields\.endpoint\]/);
assert.match(manifest, /\[settings\.fields\.token\]/);
assert.equal(extensionPackage.dependencies["@shopify/web-pixels-extension"], "^2.18.0");
for (const event of ["page_viewed", "product_viewed", "collection_viewed", "search_submitted", "cart_viewed", "checkout_started", "checkout_completed"]) {
  assert.ok(source.includes(`"${event}"`), `pixel must handle ${event}`);
}
assert.match(source, /all_standard_events/);
assert.match(source, /checkout\?\.order\?\.id/);
assert.match(source, /text\/plain;charset=UTF-8/);
assert.match(source, /keepalive: true/);
assert.match(installRoute, /variables: \{ settings: JSON\.stringify\(\{ endpoint, token \}\) \}/);
assert.doesNotMatch(source, /email|phone|shippingAddress|billingAddress/i);
console.log("Shopify attribution pixel extension contract tests passed.");
