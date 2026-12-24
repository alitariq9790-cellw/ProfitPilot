export type NormalizedShippingRate = {
  id: string;
  carrier: string;
  service: string;
  amount: number;
  currency: string;
  deliveryDays: number | null;
  deliveryDate: string | null;
};

export function normalizeShippingRates(provider: string, body: any): NormalizedShippingRate[] {
  if (provider !== "shippo" && provider !== "easypost") return [];
  const rates = Array.isArray(body?.rates) ? body.rates : [];
  return rates
    .filter((rate: any) => {
      const id = rate?.object_id || rate?.id;
      const rawAmount = provider === "shippo" ? rate?.amount : rate?.rate;
      if (typeof id !== "string" || !id.trim() || rawAmount === null || rawAmount === undefined || rawAmount === "") return false;
      const amount = Number(rawAmount);
      return Number.isFinite(amount) && amount >= 0;
    })
    .map((rate: any) => {
      const rawDays = rate.estimated_days ?? rate.delivery_days;
      const days = rawDays === null || rawDays === undefined || rawDays === "" ? NaN : Number(rawDays);
      const currency = String(rate.currency || "USD").toUpperCase();
      return {
        id: String(rate.object_id || rate.id),
        carrier: String(rate.provider || rate.carrier || "Carrier").slice(0, 80),
        service: String(rate.servicelevel?.name || rate.service || "Shipping service").slice(0, 100),
        amount: Number(provider === "shippo" ? rate.amount : rate.rate),
        currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD",
        deliveryDays: Number.isFinite(days) && days >= 0 ? days : null,
        deliveryDate: typeof (rate.estimated_delivery_date || rate.delivery_date) === "string"
          ? (rate.estimated_delivery_date || rate.delivery_date)
          : null,
      };
    })
    .sort((a: NormalizedShippingRate, b: NormalizedShippingRate) => a.amount - b.amount)
    .slice(0, 100);
}

export function selectShippingRate<T extends { id: string }>(rates: T[], rateId: string): T {
  const selected = rates.find((rate) => rate.id === rateId);
  if (!selected) throw new Error("The selected rate does not belong to this quote.");
  return selected;
}

export function validateShippingPurchase(provider: string, result: any) {
  const status = String(result?.status || result?.object_state || "").toUpperCase();
  if (["ERROR", "INVALID", "FAILED"].includes(status)) {
    throw new Error("The carrier rejected the label purchase.");
  }
  if (provider === "shippo" && status !== "SUCCESS") {
    throw new Error(`Shippo has not confirmed a successful label transaction (status: ${status || "missing"}). No label expense was recorded.`);
  }
  if (provider !== "shippo" && provider !== "easypost") {
    throw new Error("Unsupported shipping provider.");
  }
  const tracker = result?.tracker || {};
  const trackingCode = String(result?.tracking_number || tracker.tracking_code || "");
  const labelUrl = String(result?.label_url || result?.postage_label?.label_url || "");
  const purchasedId = String(result?.object_id || result?.id || "");
  if (!labelUrl || !purchasedId) {
    throw new Error("Carrier response did not include a confirmed label reference. Verify it in the carrier dashboard.");
  }
  return {
    tracker,
    trackingCode,
    labelUrl,
    purchasedId,
    trackingUrl: String(result?.tracking_url_provider || tracker.public_url || ""),
  };
}

export function resolveShopifyFulfillmentOrder(nodes: any[]): string {
  const openOrders = nodes.filter((node) => ["OPEN", "IN_PROGRESS"].includes(String(node?.status)));
  if (!openOrders.length) throw new Error("Shopify has no open fulfillment orders remaining for this order.");
  if (openOrders.length !== 1) {
    throw new Error("This order has multiple open fulfillment orders. Split and fulfill those shipments separately in Shopify.");
  }
  const id = String(openOrders[0]?.id || "");
  if (!id) throw new Error("Shopify returned an open fulfillment order without an ID.");
  return id;
}

export function validateShopifyFulfillmentResponse(body: any): string {
  const payload = body?.data?.fulfillmentCreate;
  const errors = [
    ...(Array.isArray(body?.errors) ? body.errors.map((error: any) => error?.message).filter(Boolean) : []),
    ...(Array.isArray(payload?.userErrors) ? payload.userErrors.map((error: any) => error?.message).filter(Boolean) : []),
  ];
  if (errors.length || !payload?.fulfillment?.id) {
    throw new Error(errors.join("; ") || "Shopify did not confirm fulfillment creation.");
  }
  return String(payload.fulfillment.id);
}

export function shippingExpenseReference(provider: string, purchasedId: string): string {
  if (!provider || !purchasedId) throw new Error("A provider and purchased label reference are required.");
  return `shipping-label:${provider}:${purchasedId}`;
}

export type ShippingRefundResult = { id: string; status: string; completed: boolean };
export function validateShippingRefund(provider: string, result: any): ShippingRefundResult {
  if (provider === "shippo") {
    const status = String(result?.status || "").toUpperCase();
    if (!result?.object_id || !["QUEUED", "SUCCESS"].includes(status)) {
      throw new Error(result?.messages?.[0]?.text || "Shippo did not accept the label void request.");
    }
    return { id: String(result.object_id), status: status.toLowerCase(), completed: status === "SUCCESS" };
  }
  if (provider === "easypost") {
    const status = String(result?.refund_status || "").toLowerCase();
    if (!["submitted", "refunded"].includes(status)) {
      throw new Error(status === "rejected" ? "EasyPost rejected the label refund." : "EasyPost did not confirm the label refund request.");
    }
    return { id: String(result?.id || ""), status, completed: status === "refunded" };
  }
  throw new Error("Unsupported shipping provider.");
}
export function shippingRefundExpenseReference(provider: string, purchaseId: string): string {
  if (!provider || !purchaseId) throw new Error("A provider and purchased label reference are required.");
  return `shipping-refund:${provider}:${purchaseId}`;
}
export function classifyShippingException(status: string): string | null {
  const normalized = String(status || "").toLowerCase().replace(/[ -]+/g, "_");
  if (["failure", "exception", "delivery_exception", "return_to_sender", "returned", "cancelled", "canceled"].includes(normalized)) return normalized;
  return null;
}
