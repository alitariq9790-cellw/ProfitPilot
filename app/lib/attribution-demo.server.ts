export type DemoTouch = { channel: string; campaign: string };
export type DemoOrder = { id: string; revenue: number; touches: DemoTouch[] };
export type DemoCampaign = {
  key: string; channel: string; campaign: string;
  firstTouchRevenue: number; lastTouchRevenue: number;
  linearRevenue: number; weightedRevenue: number;
  spend: number; orders: number;
};

const DEMO_ORDERS: DemoOrder[] = [
  { id: "DEMO-1001", revenue: 180, touches: [{ channel: "Meta", campaign: "Spring prospecting" }, { channel: "Google", campaign: "Brand search" }] },
  { id: "DEMO-1002", revenue: 240, touches: [{ channel: "TikTok", campaign: "Creator launch" }, { channel: "Meta", campaign: "Spring prospecting" }, { channel: "Email", campaign: "Welcome flow" }] },
  { id: "DEMO-1003", revenue: 95, touches: [{ channel: "Google", campaign: "Brand search" }] },
  { id: "DEMO-1004", revenue: 320, touches: [{ channel: "Meta", campaign: "Spring prospecting" }, { channel: "Email", campaign: "Welcome flow" }] },
  { id: "DEMO-1005", revenue: 150, touches: [{ channel: "TikTok", campaign: "Creator launch" }, { channel: "Google", campaign: "Brand search" }] },
  { id: "DEMO-1006", revenue: 210, touches: [{ channel: "Email", campaign: "Welcome flow" }] },
];

const DEMO_SPEND = [
  { channel: "Meta", campaign: "Spring prospecting", spend: 260 },
  { channel: "Google", campaign: "Brand search", spend: 140 },
  { channel: "TikTok", campaign: "Creator launch", spend: 110 },
  { channel: "Email", campaign: "Welcome flow", spend: 35 },
];

export function buildAttributionDemoReport() {
  const weights = { first: 40, middle: 20, last: 40 };
  const rows = new Map<string, DemoCampaign>();
  for (const spend of DEMO_SPEND) {
    const key = `${spend.channel.toLowerCase()}::${spend.campaign.toLowerCase()}`;
    rows.set(key, {
      key, channel: spend.channel, campaign: spend.campaign,
      firstTouchRevenue: 0, lastTouchRevenue: 0, linearRevenue: 0,
      weightedRevenue: 0, spend: spend.spend, orders: 0,
    });
  }

  let firstTouchRevenue = 0;
  let lastTouchRevenue = 0;
  let linearRevenue = 0;
  let weightedRevenue = 0;
  const journeys = DEMO_ORDERS.map((order) => {
    const touches = order.touches;
    firstTouchRevenue += order.revenue;
    lastTouchRevenue += order.revenue;
    linearRevenue += order.revenue;
    weightedRevenue += order.revenue;
    const positional = touches.length === 1
      ? [100]
      : touches.length === 2
        ? [weights.first, weights.last]
        : [weights.first, ...Array(touches.length - 2).fill(weights.middle / (touches.length - 2)), weights.last];
    const totalWeight = positional.reduce((sum, value) => sum + value, 0);
    touches.forEach((touch, index) => {
      const key = `${touch.channel.toLowerCase()}::${touch.campaign.toLowerCase()}`;
      const row = rows.get(key);
      if (!row) return;
      const share = touches.length ? 1 / touches.length : 0;
      const weightedShare = totalWeight > 0 ? positional[index] / totalWeight : share;
      if (index === 0) row.firstTouchRevenue += order.revenue;
      if (index === touches.length - 1) row.lastTouchRevenue += order.revenue;
      row.linearRevenue += order.revenue * share;
      row.weightedRevenue += order.revenue * weightedShare;
      row.orders += share;
    });
    return {
      id: order.id,
      revenue: order.revenue,
      path: touches.map((touch) => `${touch.channel} · ${touch.campaign}`).join(" → "),
      touchCount: touches.length,
    };
  });

  const campaigns = [...rows.values()].map((row) => ({
    ...row,
    linearRoas: row.spend > 0 ? row.linearRevenue / row.spend : null,
  })).sort((a, b) => b.linearRevenue - a.linearRevenue);
  const totalRevenue = DEMO_ORDERS.reduce((sum, order) => sum + order.revenue, 0);
  const totalSpend = DEMO_SPEND.reduce((sum, entry) => sum + entry.spend, 0);
  return {
    mode: "demo" as const,
    currency: "USD",
    orderCount: DEMO_ORDERS.length,
    touchpointCount: DEMO_ORDERS.reduce((sum, order) => sum + order.touches.length, 0),
    totalRevenue,
    totalSpend,
    blendedRoas: totalSpend > 0 ? totalRevenue / totalSpend : null,
    weights,
    campaigns,
    journeys,
    modelTotals: { firstTouchRevenue, lastTouchRevenue, linearRevenue, weightedRevenue },
  };
}
