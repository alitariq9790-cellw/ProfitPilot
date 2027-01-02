import { register } from "@shopify/web-pixels-extension";

const ALLOWED_EVENTS = new Set([
  "page_viewed",
  "product_viewed",
  "collection_viewed",
  "search_submitted",
  "cart_viewed",
  "checkout_started",
  "checkout_completed",
]);

function readCampaignContext(event) {
  const location = event?.context?.document?.location;
  const href = typeof location?.href === "string" ? location.href : "";
  let params;
  try {
    params = new URL(href).searchParams;
  } catch {
    params = new URLSearchParams();
  }
  const referrer = typeof event?.context?.document?.referrer === "string"
    ? event.context.document.referrer
    : "";
  return {
    url: href.slice(0, 2000),
    referrer: referrer.slice(0, 1000),
    utmSource: params.get("utm_source"),
    utmMedium: params.get("utm_medium"),
    utmCampaign: params.get("utm_campaign"),
  };
}

register(({ analytics, settings }) => {
  const endpoint = typeof settings?.endpoint === "string" ? settings.endpoint : "";
  const token = typeof settings?.token === "string" ? settings.token : "";
  if (!endpoint.startsWith("https://") || !/^[a-f0-9]{64}$/i.test(token)) return;

  analytics.subscribe("all_standard_events", async (event) => {
    if (!ALLOWED_EVENTS.has(event?.name)) return;
    if (typeof event?.id !== "string" || typeof event?.clientId !== "string" || !event.clientId) return;

    const context = readCampaignContext(event);
    const orderId = event.name === "checkout_completed"
      ? event?.data?.checkout?.order?.id
      : null;

    const payload = {
      token,
      eventId: event.id,
      clientId: event.clientId,
      eventName: event.name,
      occurredAt: event.timestamp,
      orderId: typeof orderId === "string" ? orderId : null,
      ...context,
    };

    try {
      await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify(payload),
        keepalive: true,
      });
    } catch {
      // Storefront analytics must never interfere with the shopper's checkout.
    }
  });
});
