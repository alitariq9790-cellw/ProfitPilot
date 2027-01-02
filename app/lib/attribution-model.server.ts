export type AttributionTouch = {
  occurredAt: Date; eventName: string; utmSource?: string | null;
  utmMedium?: string | null; utmCampaign?: string | null; referrer?: string | null;
};
export type AttributionWeights = { first: number; middle: number; last: number };
export type AttributionCredit = {
  key: string; channel: string; campaign: string;
  firstTouchRevenue: number; lastTouchRevenue: number; linearRevenue: number;
  weightedRevenue: number; attributedOrders: number; weightedOrders: number; touchpoints: number;
};
export type OrderAttribution = { touches: AttributionCredit[]; touchpointCount: number; conversionDays: number };
function classify(source: string, medium: string, referrer: string) {
  const s = source.toLowerCase(), m = medium.toLowerCase(), r = referrer.toLowerCase();
  if (s.includes("facebook") || s.includes("instagram") || s === "meta") return "Meta";
  if (s.includes("google") || m.includes("cpc") || m.includes("ppc")) return "Google";
  if (s.includes("tiktok")) return "TikTok";
  if (s.includes("pinterest")) return "Pinterest";
  if (m.includes("email") || s.includes("klaviyo") || s.includes("mailchimp")) return "Email";
  if (m.includes("affiliate")) return "Affiliate";
  if (r.includes("facebook.com") || r.includes("instagram.com")) return "Meta";
  if (r.includes("google.")) return "Google";
  if (r.includes("tiktok.com")) return "TikTok";
  if (r.includes("pinterest.")) return "Pinterest";
  return source || referrer ? "Other identified" : "Unattributed";
}
function normalizeWeights(weights: AttributionWeights): AttributionWeights {
  const values = [weights.first, weights.middle, weights.last];
  if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 100) || values.reduce((sum, value) => sum + value, 0) !== 100) return { first: 40, middle: 20, last: 40 };
  return weights;
}
/** Allocate an order across distinct campaigns in its observed consented journey. */
export function calculateOrderAttribution(input: {
  orderRevenue: number; orderCreatedAt: Date; touchpoints: AttributionTouch[];
  weights: AttributionWeights; lookbackDays?: number;
}): OrderAttribution | null {
  const { orderRevenue, orderCreatedAt } = input;
  const lookbackDays = input.lookbackDays ?? 90;
  const orderTime = orderCreatedAt instanceof Date ? orderCreatedAt.getTime() : NaN;
  if (!Number.isFinite(orderTime) || !Number.isFinite(orderRevenue) || orderRevenue < 0 || !Number.isFinite(lookbackDays) || lookbackDays <= 0) return null;
  const start = orderTime - lookbackDays * 86_400_000;
  const validJourney = input.touchpoints.filter((touch) => {
    const time = touch.occurredAt instanceof Date ? touch.occurredAt.getTime() : NaN;
    return Number.isFinite(time) && time >= start && time <= orderTime && touch.eventName !== "checkout_completed";
  }).sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const distinct = new Map<string, { channel: string; campaign: string; firstAt: Date; touchpoints: number }>();
  for (const touch of validJourney) {
    const source = touch.utmSource?.trim() ?? "", medium = touch.utmMedium?.trim() ?? "", referrer = touch.referrer?.trim() ?? "";
    const channel = classify(source, medium, referrer);
    const campaign = touch.utmCampaign?.trim() || (source ? `${source} (no campaign)` : channel === "Unattributed" ? "Direct / unattributed" : referrer || channel);
    const key = `${channel.toLowerCase()}::${campaign.toLowerCase()}`;
    const existing = distinct.get(key);
    if (existing) existing.touchpoints += 1;
    else distinct.set(key, { channel, campaign, firstAt: touch.occurredAt, touchpoints: 1 });
  }
  const entries = [...distinct.entries()];
  if (!entries.length) return null;
  const weights = normalizeWeights(input.weights);
  const positional = entries.length === 1 ? [100] : entries.length === 2
    ? [weights.first, weights.last]
    : [weights.first, ...Array(entries.length - 2).fill(weights.middle / (entries.length - 2)), weights.last];
  const weightTotal = positional.reduce((sum, value) => sum + value, 0);
  const equalShare = 1 / entries.length;
  const conversionDays = Math.max(0, (orderTime - entries[0][1].firstAt.getTime()) / 86_400_000);
  return {
    touches: entries.map(([key, item], index) => {
      const weightedShare = weightTotal > 0 ? positional[index] / weightTotal : equalShare;
      return {
        key, channel: item.channel, campaign: item.campaign,
        firstTouchRevenue: index === 0 ? orderRevenue : 0,
        lastTouchRevenue: index === entries.length - 1 ? orderRevenue : 0,
        linearRevenue: orderRevenue * equalShare, weightedRevenue: orderRevenue * weightedShare,
        attributedOrders: equalShare, weightedOrders: weightedShare, touchpoints: item.touchpoints,
      };
    }),
    touchpointCount: validJourney.length, conversionDays,
  };
}
