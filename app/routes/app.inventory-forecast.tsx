import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { Form, useFetcher } from "react-router";
import prisma from "../db.server";
import { calculateSupplierReorderPlan } from "../lib/reorder-planning.server";

const HISTORY_DAYS = 90;
const MAX_ORDERS = 10000;
const MAX_VARIANTS = 10000;

const ORDERS_QUERY = `#graphql
  query InventoryForecastOrders($after: String, $query: String!) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
      edges {
        cursor
        node {
          createdAt
          cancelledAt
          lineItems(first: 250) {
            edges {
              node {
                quantity
                currentQuantity
                variant { id }
              }
            }
            pageInfo { hasNextPage }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
    shop { currencyCode email }
  }`;

const VARIANTS_QUERY = `#graphql
  query InventoryForecastVariants($after: String) {
    productVariants(first: 250, after: $after) {
      edges {
        cursor
        node {
          id
          title
          sku
          inventoryQuantity
          inventoryPolicy
          inventoryItem { tracked unitCost { amount currencyCode } }
          product { title status }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

type DailyDemand = { [key: string]: number };
type SupplierProfile = {
  variantId: string;
  supplierId: string;
  leadTimeDays: number;
  minimumOrderQuantity: number;
  orderMultiple: number;
  unitCost: number | null;
  currency: string;
  supplier: { name: string };
};
function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}
function mean(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
function standardDeviation(values: number[]) {
  if (values.length < 2) return 0;
  const average = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
}
function safeNumber(value: unknown, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const leadTimeDays = Math.min(120, Math.max(1, Math.round(safeNumber(url.searchParams.get("leadTime"), 14))));
  const targetCoverDays = Math.min(180, Math.max(7, Math.round(safeNumber(url.searchParams.get("cover"), 30))));
  const serviceLevel = 0.95;
  const zScore = 1.645;
  const now = new Date();
  const since = new Date(now);
  since.setDate(since.getDate() - HISTORY_DAYS);
  const orderQuery = `created_at:>=${since.toISOString()}`;

  const [supplierProfilesRaw, suppliersRaw] = await Promise.all([
    prisma.supplierVariantProfile.findMany({ where: { shop: session.shop }, include: { supplier: true } }),
    prisma.supplier.findMany({ where: { shop: session.shop }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const supplierProfiles = supplierProfilesRaw as SupplierProfile[];
  const suppliers = suppliersRaw as { id: string; name: string }[];
  const profileByVariant = new Map<string, SupplierProfile>(supplierProfiles.map((profile) => [profile.variantId, profile]));
  const demandByVariant = new Map<string, DailyDemand>();
  let orderCount = 0;
  let hasMoreOrders = true;
  let orderAfter: string | null = null;
  let orderLimitReached = false;
  let lineItemLimitReached = false;
  let currency = "USD";
  let shopEmail: string | null = null;

  while (hasMoreOrders && orderCount < MAX_ORDERS) {
    const response: any = await admin.graphql(ORDERS_QUERY, { variables: { after: orderAfter, query: orderQuery } });
    const body: any = await response.json();
    if (body.errors?.length) throw new Error(body.errors.map((error: any) => error.message).join("; "));
    currency = body.data?.shop?.currencyCode ?? currency;
    shopEmail = body.data?.shop?.email ?? shopEmail;
    const connection: any = body.data?.orders;
    for (const edge of connection?.edges ?? []) {
      const order = edge.node;
      orderCount += 1;
      if (order.lineItems?.pageInfo?.hasNextPage) lineItemLimitReached = true;
      if (order.cancelledAt) continue;
      const orderDay = dayKey(new Date(order.createdAt));
      for (const lineEdge of order.lineItems?.edges ?? []) {
        const line = lineEdge.node;
        const variantId = line.variant?.id;
        if (!variantId) continue;
        const units = Math.max(0, safeNumber(line.currentQuantity, safeNumber(line.quantity)));
        if (!units) continue;
        const daily = demandByVariant.get(variantId) ?? {};
        daily[orderDay] = (daily[orderDay] ?? 0) + units;
        demandByVariant.set(variantId, daily);
      }
      if (orderCount >= MAX_ORDERS) break;
    }
    const ordersHaveNextPage = Boolean(connection?.pageInfo?.hasNextPage);
    if (orderCount >= MAX_ORDERS && ordersHaveNextPage) orderLimitReached = true;
    hasMoreOrders = ordersHaveNextPage && orderCount < MAX_ORDERS;
    orderAfter = connection?.pageInfo?.endCursor ?? null;
    if (hasMoreOrders && !orderAfter) throw new Error("Shopify order pagination stopped unexpectedly.");
  }

  const automateSubscription = shopEmail ? await prisma.billingSubscription.findFirst({
    where: { customerEmail: shopEmail, planCode: "automate", status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  }) : null;

  const variants: any[] = [];
  let variantsAfter: string | null = null;
  let hasMoreVariants = true;
  let variantLimitReached = false;
  while (hasMoreVariants && variants.length < MAX_VARIANTS) {
    const response: any = await admin.graphql(VARIANTS_QUERY, { variables: { after: variantsAfter } });
    const body: any = await response.json();
    if (body.errors?.length) throw new Error(body.errors.map((error: any) => error.message).join("; "));
    const connection: any = body.data?.productVariants;
    variants.push(...(connection?.edges ?? []).map((edge: any) => edge.node));
    const variantsHaveNextPage = Boolean(connection?.pageInfo?.hasNextPage);
    if (variants.length >= MAX_VARIANTS && variantsHaveNextPage) variantLimitReached = true;
    hasMoreVariants = variantsHaveNextPage && variants.length < MAX_VARIANTS;
    variantsAfter = connection?.pageInfo?.endCursor ?? null;
    if (hasMoreVariants && !variantsAfter) throw new Error("Shopify variant pagination stopped unexpectedly.");
  }

  const startOfDay = new Date(now);
  startOfDay.setUTCHours(0, 0, 0, 0);
  const rows = variants
    .filter((variant) => variant.inventoryItem?.tracked && variant.inventoryQuantity != null && variant.product?.status !== "ARCHIVED")
    .map((variant) => {
      const daily = demandByVariant.get(variant.id) ?? {};
      const days = Array.from({ length: HISTORY_DAYS }, (_, index) => {
        const date = new Date(startOfDay);
        date.setUTCDate(date.getUTCDate() - (HISTORY_DAYS - 1 - index));
        return daily[dayKey(date)] ?? 0;
      });
      const last7 = mean(days.slice(-7));
      const prior7 = mean(days.slice(-14, -7));
      const avg14 = mean(days.slice(-14));
      const avg30 = mean(days.slice(-30));
      const avg90 = mean(days);
      // Blend short-, medium- and long-term rates to reduce noise while reacting to recent changes.
      const forecastDaily = avg14 * 0.5 + avg30 * 0.3 + avg90 * 0.2;
      const volatility = standardDeviation(days.slice(-30));
      const stock = safeNumber(variant.inventoryQuantity);
      const supplierProfile = profileByVariant.get(variant.id);
      const effectiveLeadTime = supplierProfile?.leadTimeDays ?? leadTimeDays;
      const moq = Math.max(1, supplierProfile?.minimumOrderQuantity ?? 1);
      const multiple = Math.max(1, supplierProfile?.orderMultiple ?? 1);
      const reorderPlan = calculateSupplierReorderPlan({
        forecastDaily,
        demandVolatility: volatility,
        availableStock: stock,
        leadTimeDays: effectiveLeadTime,
        targetCoverDays,
        minimumOrderQuantity: moq,
        orderMultiple: multiple,
        zScore,
      });
      const { safetyStock, reorderPoint, suggestedReorder } = reorderPlan;
      const daysCover = forecastDaily > 0 ? stock / forecastDaily : null;
      const trendPct = prior7 > 0 ? ((last7 - prior7) / prior7) * 100 : (last7 > 0 ? 100 : 0);
      const forecast7 = forecastDaily * 7;
      const forecast14 = forecastDaily * 14;
      const forecast30 = forecastDaily * 30;
      const confidence = orderCount < 10 ? "Low" : avg90 === 0 ? "No recent sales" : days.filter((value) => value > 0).length >= 20 ? "Moderate" : "Low";
      const status = stock <= 0 ? "Out of stock" : stock <= reorderPoint ? "Reorder now" : daysCover != null && daysCover < effectiveLeadTime + 7 ? "At risk" : "Healthy";
      return {
        id: variant.id,
        supplierId: supplierProfile?.supplierId ?? "",
        supplierName: supplierProfile?.supplier?.name ?? "Unassigned",
        supplierLeadTime: effectiveLeadTime,
        supplierMoq: moq,
        supplierMultiple: multiple,
        title: variant.product?.title ?? "Untitled product",
        variantTitle: variant.title === "Default Title" ? "" : variant.title,
        sku: variant.sku ?? "",
        stock,
        avgDaily: forecastDaily,
        forecast7,
        forecast14,
        forecast30,
        daysCover,
        safetyStock,
        reorderPoint,
        suggestedReorder,
        trendPct,
        confidence,
        status,
        unitCost: supplierProfile?.unitCost ?? (variant.inventoryItem?.unitCost?.amount == null ? null : safeNumber(variant.inventoryItem.unitCost.amount)),
        costCurrency: supplierProfile?.unitCost != null ? supplierProfile.currency : variant.inventoryItem?.unitCost?.currencyCode ?? currency,
        inventoryPolicy: variant.inventoryPolicy,
        activeDays: days.filter((value) => value > 0).length,
      };
    })
    .sort((a, b) => {
      const rank = (status: string) => status === "Out of stock" ? 0 : status === "Reorder now" ? 1 : status === "At risk" ? 2 : 3;
      return rank(a.status) - rank(b.status) || (a.daysCover ?? 9999) - (b.daysCover ?? 9999);
    });

  const reorderRows = rows.filter((row) => row.suggestedReorder > 0);
  const estimatedReorderValue = reorderRows.reduce((sum, row) => sum + (row.unitCost == null || row.costCurrency !== currency ? 0 : row.unitCost * row.suggestedReorder), 0);
  const reorderCostCurrencyCoverage = reorderRows.length ? reorderRows.filter((row) => row.unitCost != null && row.costCurrency === currency).length / reorderRows.length * 100 : 0;
  const costCoverage = rows.length ? rows.filter((row) => row.unitCost != null).length / rows.length * 100 : 0;
  const noSalesCount = rows.filter((row) => row.avgDaily === 0).length;

  return {
    currency,
    suppliers,
    canUseAi: Boolean(automateSubscription),
    aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    leadTimeDays,
    targetCoverDays,
    serviceLevel,
    orderCount,
    orderLimitReached,
    variantCount: rows.length,
    rows,
    reorderCount: reorderRows.length,
    outOfStockCount: rows.filter((row) => row.status === "Out of stock").length,
    atRiskCount: rows.filter((row) => row.status === "At risk" || row.status === "Reorder now").length,
    estimatedReorderValue,
    reorderCostCurrencyCoverage,
    costCoverage,
    noSalesCount,
    variantLimitReached,
    lineItemLimitReached,
  };
};

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return value.toFixed(2) + " " + currency; }
}

export default function InventoryForecast() {
  const aiFetcher = useFetcher<{ explanation?: string; error?: string }>();
  const d = useLoaderData<typeof loader>();
  const reorderRows = d.rows.filter((row) => row.suggestedReorder > 0);
  return (
    <s-page heading="Inventory demand forecast">
      <s-section>
        <s-paragraph>Demand estimates use Shopify order-line quantities from the last 90 days, blending the latest 14-day, 30-day and 90-day daily sales rates. Forecasts are operational estimates, not machine-learning predictions. Cancelled orders are excluded; Shopify current quantities are used so refunded/removed units are not counted as retained sales.</s-paragraph>
        <s-stack direction="inline" gap="small">
          <s-button href={`/app/inventory-forecast?leadTime=7&cover=${d.targetCoverDays}`} variant={d.leadTimeDays === 7 ? "primary" : "secondary"}>7-day lead</s-button>
          <s-button href={`/app/inventory-forecast?leadTime=14&cover=${d.targetCoverDays}`} variant={d.leadTimeDays === 14 ? "primary" : "secondary"}>14-day lead</s-button>
          <s-button href={`/app/inventory-forecast?leadTime=30&cover=${d.targetCoverDays}`} variant={d.leadTimeDays === 30 ? "primary" : "secondary"}>30-day lead</s-button>
          <s-button href={`/app/inventory-forecast?leadTime=${d.leadTimeDays}&cover=30`} variant={d.targetCoverDays === 30 ? "primary" : "secondary"}>30-day cover</s-button>
          <s-button href={`/app/inventory-forecast?leadTime=${d.leadTimeDays}&cover=60`} variant={d.targetCoverDays === 60 ? "primary" : "secondary"}>60-day cover</s-button>
        </s-stack>
      </s-section>
      {(d.orderLimitReached || d.variantLimitReached || d.lineItemLimitReached) && <s-section><s-banner tone="warning" heading="Large store reporting limit">This forecast reached a safety limit or encountered an order with more than 250 line items. Some sales history or variants may be missing, so reorder quantities may be understated.</s-banner></s-section>}
      <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
        <s-grid-item><s-section heading="Tracked variants"><s-heading>{d.variantCount.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Reorder recommendations"><s-heading>{d.reorderCount.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Out of stock"><s-heading>{d.outOfStockCount.toLocaleString()}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="At risk / reorder now"><s-heading>{d.atRiskCount.toLocaleString()}</s-heading></s-section></s-grid-item>
      </s-grid>
      <s-section heading="Reorder planning">
        <s-paragraph>Supplier lead times, minimum order quantities (MOQ), order multiples and supplier-specific unit costs override store-wide assumptions when configured. Unmapped variants use the selected default lead time. Assumed supplier lead time: {d.leadTimeDays} days. Target cover after replenishment: {d.targetCoverDays} days. Safety stock targets a 95% service level using recent daily demand variability. This is a suggested purchase quantity, not a purchase order.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-heading>{money(d.estimatedReorderValue, d.currency)}</s-heading><s-text>Estimated reorder cost with known unit costs in {d.currency}</s-text></s-grid-item>
          <s-grid-item><s-heading>{d.costCoverage.toFixed(1)}%</s-heading><s-text>Tracked variants with unit cost available</s-text></s-grid-item>
        </s-grid>
      </s-section>
      <s-section heading="Demand forecast by product variant">
        {d.rows.length === 0 ? <s-banner tone="info">No tracked inventory variants were returned by Shopify. Confirm products are inventory-tracked and the app has the required read_products and read_inventory access.</s-banner> : <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Product / variant</s-table-header>
            <s-table-header>SKU</s-table-header>
            <s-table-header>Available</s-table-header>
            <s-table-header>7-day demand</s-table-header>
            <s-table-header>14-day demand</s-table-header>
            <s-table-header>30-day demand</s-table-header>
            <s-table-header>Days cover</s-table-header>
            <s-table-header>30-day trend</s-table-header>
            <s-table-header>Safety stock</s-table-header>
            <s-table-header>Reorder point</s-table-header>
            <s-table-header>Suggested order</s-table-header>
            <s-table-header>Status</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {d.rows.slice(0, 250).map((row) => <s-table-row key={row.id}>
              <s-table-cell>{row.title}{row.variantTitle ? " · " + row.variantTitle : ""}</s-table-cell>
              <s-table-cell>{row.sku || "—"}</s-table-cell>
              <s-table-cell>{row.stock}</s-table-cell>
              <s-table-cell>{row.forecast7.toFixed(1)}</s-table-cell>
              <s-table-cell>{row.forecast14.toFixed(1)}</s-table-cell>
              <s-table-cell>{row.forecast30.toFixed(1)}</s-table-cell>
              <s-table-cell>{row.daysCover == null ? "No recent sales" : row.daysCover.toFixed(1)}</s-table-cell>
              <s-table-cell>{row.trendPct > 0 ? "+" : ""}{row.trendPct.toFixed(1)}%</s-table-cell>
              <s-table-cell>{row.safetyStock}</s-table-cell>
              <s-table-cell>{row.reorderPoint}</s-table-cell>
              <s-table-cell>{row.suggestedReorder || "—"}</s-table-cell>
              <s-table-cell>{row.status} · {row.confidence}</s-table-cell>
            </s-table-row>)}
          </s-table-body>
        </s-table>}
        {d.rows.length > 250 && <s-paragraph>Showing the 250 highest-priority variants. {d.rows.length - 250} additional tracked variants are included in summary totals.</s-paragraph>}
      </s-section>
      <s-section heading="Supplier profiles">
        <Form method="post">
          <input type="hidden" name="intent" value="create_supplier" />
          <label>New supplier name <input name="supplierName" required maxLength={120} placeholder="Supplier company" /></label>
          <label>Supplier currency <input name="supplierCurrency" defaultValue={d.currency} maxLength={3} /></label>
          <button type="submit">Add supplier</button>
        </Form>
        <s-paragraph>Assign suppliers to variants and set their actual lead time, MOQ, order multiple and purchase unit cost. Supplier values are used in reorder quantities and cost estimates.</s-paragraph>
        {d.suppliers.length === 0 ? <s-banner tone="info">Add suppliers before configuring supplier-aware reorder recommendations. Use the form above to create your first supplier, then assign it to any tracked variant below.</s-banner> : null}
        {d.rows.slice(0, 100).map((row) => <s-section key={row.id} heading={row.title + (row.variantTitle ? " · " + row.variantTitle : "")}>
          <form method="post">
            <input type="hidden" name="intent" value="save_supplier_profile" />
            <input type="hidden" name="variantId" value={row.id} />
            <input type="hidden" name="sku" value={row.sku} />
            <label>Supplier <select name="supplierId" defaultValue={row.supplierId}><option value="">Choose supplier</option>{d.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
            <label>Lead time (days) <input name="leadTimeDays" type="number" min="1" max="180" defaultValue={row.supplierLeadTime} /></label>
            <label>Minimum order quantity <input name="minimumOrderQuantity" type="number" min="1" defaultValue={row.supplierMoq} /></label>
            <label>Order multiple <input name="orderMultiple" type="number" min="1" defaultValue={row.supplierMultiple} /></label>
            <label>Unit cost <input name="unitCost" type="number" min="0" step="0.01" defaultValue={row.unitCost ?? ""} /></label>
            <label>Currency <input name="currency" maxLength={3} defaultValue={row.costCurrency} /></label>
            <button type="submit">Save supplier profile</button>
          </form>
        </s-section>)}
      </s-section>
      <s-section heading="Reorder queue">
        {reorderRows.length === 0 ? <s-paragraph>No variants currently cross the reorder threshold based on the selected lead time and target cover.</s-paragraph> : <s-table>
          <s-table-header-row><s-table-header listSlot="primary">Product</s-table-header><s-table-header>SKU</s-table-header><s-table-header>Supplier</s-table-header><s-table-header>Lead time</s-table-header><s-table-header>MOQ / multiple</s-table-header><s-table-header>Suggested quantity</s-table-header><s-table-header>Unit cost</s-table-header><s-table-header>Estimated cost</s-table-header></s-table-header-row>
          <s-table-body>{reorderRows.slice(0, 100).map((row) => <s-table-row key={row.id}>
            <s-table-cell>{row.title}{row.variantTitle ? " · " + row.variantTitle : ""}</s-table-cell>
            <s-table-cell>{row.sku || "—"}</s-table-cell>
            <s-table-cell>{row.supplierName}</s-table-cell>
            <s-table-cell>{row.supplierLeadTime} days</s-table-cell>
            <s-table-cell>{row.supplierMoq} / {row.supplierMultiple}</s-table-cell>
            <s-table-cell>{row.suggestedReorder}</s-table-cell>
            <s-table-cell>{row.unitCost == null ? "Missing" : money(row.unitCost, row.costCurrency)}</s-table-cell>
            <s-table-cell>{row.unitCost == null ? "Unknown" : money(row.unitCost * row.suggestedReorder, row.costCurrency)}</s-table-cell>
          </s-table-row>)}</s-table-body>
        </s-table>}
      </s-section>
      {d.canUseAi ? <s-section heading="Automate AI explanation">
        <s-paragraph>AI explanations are available only to active Automate subscribers. The model explains the highest-priority supplier-aware recommendations; it does not place orders.</s-paragraph>
        {!d.aiConfigured ? <s-banner tone="warning">Gemini is not configured for this Preview branch yet. Add GEMINI_API_KEY in Vercel Preview environment variables for this branch.</s-banner> : null}
        <aiFetcher.Form method="post">
          <input type="hidden" name="intent" value="explain" />
          <input type="hidden" name="recommendations" value={JSON.stringify(reorderRows.slice(0, 20).map((row) => ({ product: row.title, variant: row.variantTitle, sku: row.sku, supplier: row.supplierName, availableStock: row.stock, forecastDailyUnits: Number(row.avgDaily.toFixed(3)), leadTimeDays: row.supplierLeadTime, safetyStock: row.safetyStock, reorderPoint: row.reorderPoint, suggestedOrderUnits: row.suggestedReorder, minimumOrderQuantity: row.supplierMoq, orderMultiple: row.supplierMultiple, unitCost: row.unitCost, currency: row.costCurrency, confidence: row.confidence })))}/>
          <button type="submit" disabled={aiFetcher.state !== "idle" || !d.aiConfigured}>Generate AI reorder explanation</button>
        </aiFetcher.Form>
        {aiFetcher.data?.explanation ? <s-paragraph>{aiFetcher.data.explanation}</s-paragraph> : null}
        {aiFetcher.data?.error ? <s-banner tone="warning">{aiFetcher.data.error}</s-banner> : null}
      </s-section> : null}
      <s-section slot="aside" heading="Forecast quality and assumptions">
        <s-paragraph>{d.orderCount.toLocaleString()} orders analyzed across 90 days. {d.noSalesCount} tracked variants had no sales in this period.</s-paragraph>
        <s-paragraph>Recent demand receives greater weight, but the model does not yet include promotions, stockout-censored demand, supplier calendars, purchase-order inbound quantities, seasonality beyond the 90-day window or channel-specific inventory reservations.</s-paragraph>
        <s-paragraph>Estimated reorder value includes only variants whose unit-cost currency matches the shop currency. Reorder cost currency coverage: {d.reorderCostCurrencyCoverage.toFixed(1)}% of recommended variants. Costs in other currencies are excluded from the total rather than converted using an assumed exchange rate.</s-paragraph>
      </s-section>
    </s-page>
  );
}

export const action = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent === "create_supplier") {
    const name = String(form.get("supplierName") ?? "").trim().slice(0, 120);
    if (!name) return Response.json({ error: "Enter a supplier name." }, { status: 400 });
    const currency = String(form.get("supplierCurrency") ?? "USD").trim().slice(0, 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return Response.json({ error: "Enter a valid three-letter currency code." }, { status: 400 });
    await prisma.supplier.upsert({ where: { shop_name: { shop: session.shop, name } }, create: { shop: session.shop, name, currency }, update: { currency } });
    return Response.redirect(new URL("/app/inventory-forecast", request.url));
  }
  if (intent === "save_supplier_profile") {
    const variantId = String(form.get("variantId") ?? "");
    const supplierId = String(form.get("supplierId") ?? "");
    const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, shop: session.shop } });
    if (!variantId || !supplier) return Response.json({ error: "Choose a valid supplier for this Shopify variant." }, { status: 400 });
    const variantResponse = await admin.graphql(`#graphql
      query VerifySupplierVariant($id: ID!) {
        node(id: $id) { ... on ProductVariant { id } }
      }`, { variables: { id: variantId } });
    const variantBody: any = await variantResponse.json();
    if (variantBody.errors?.length || variantBody.data?.node?.id !== variantId) {
      return Response.json({ error: "That variant could not be verified in this Shopify store." }, { status: 400 });
    }
    const currency = String(form.get("currency") ?? "USD").trim().slice(0, 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return Response.json({ error: "Enter a valid three-letter currency code." }, { status: 400 });
    const parseCost = () => {
      if (form.get("unitCost") === "") return null;
      const value = Number(form.get("unitCost"));
      return Number.isFinite(value) ? Math.max(0, value) : null;
    };
    const integer = (key: string, fallback: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(form.get(key)) || fallback)));
    await prisma.supplierVariantProfile.upsert({
      where: { shop_variantId: { shop: session.shop, variantId } },
      create: { shop: session.shop, variantId, supplierId, sku: String(form.get("sku") ?? "").slice(0, 100), leadTimeDays: integer("leadTimeDays", 14, 1, 180), minimumOrderQuantity: integer("minimumOrderQuantity", 1, 1, 100000), orderMultiple: integer("orderMultiple", 1, 1, 100000), unitCost: parseCost(), currency },
      update: { supplierId, sku: String(form.get("sku") ?? "").slice(0, 100), leadTimeDays: integer("leadTimeDays", 14, 1, 180), minimumOrderQuantity: integer("minimumOrderQuantity", 1, 1, 100000), orderMultiple: integer("orderMultiple", 1, 1, 100000), unitCost: parseCost(), currency },
    });
    return Response.json({ saved: true });
  }
  if (intent !== "explain") return Response.json({ error: "Unsupported action." }, { status: 400 });
  const shopResponse: any = await admin.graphql("#graphql query ReorderShopEmail { shop { email } }");
  const shopBody: any = await shopResponse.json();
  const shopEmail = shopBody.data?.shop?.email as string | undefined;
  const subscription = shopEmail ? await prisma.billingSubscription.findFirst({
    where: { customerEmail: shopEmail, planCode: "automate", status: "ACTIVE" },
    orderBy: { createdAt: "desc" },
  }) : null;
  if (!subscription) return Response.json({ error: "AI reorder explanations require an active Automate subscription linked to this Shopify account." }, { status: 403 });
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  if (!apiKey || !/^[a-zA-Z0-9._-]+$/.test(model)) return Response.json({ error: "Gemini AI is not configured for this deployment. Add GEMINI_API_KEY and, optionally, GEMINI_MODEL." }, { status: 503 });
  let recommendations: unknown[] = [];
  try {
    const parsed = JSON.parse(String(form.get("recommendations") ?? "[]"));
    if (Array.isArray(parsed)) recommendations = parsed.slice(0, 20).map((item: any) => ({ product: String(item.product ?? "").slice(0, 120), variant: String(item.variant ?? "").slice(0, 80), sku: String(item.sku ?? "").slice(0, 80), supplier: String(item.supplier ?? "").slice(0, 120), availableStock: Math.max(0, Number(item.availableStock) || 0), forecastDailyUnits: Math.max(0, Number(item.forecastDailyUnits) || 0), leadTimeDays: Math.min(180, Math.max(1, Number(item.leadTimeDays) || 14)), safetyStock: Math.max(0, Number(item.safetyStock) || 0), reorderPoint: Math.max(0, Number(item.reorderPoint) || 0), suggestedOrderUnits: Math.max(0, Number(item.suggestedOrderUnits) || 0), minimumOrderQuantity: Math.max(1, Number(item.minimumOrderQuantity) || 1), orderMultiple: Math.max(1, Number(item.orderMultiple) || 1), unitCost: item.unitCost == null ? null : Math.max(0, Number(item.unitCost) || 0), currency: String(item.currency ?? "").slice(0, 3), confidence: String(item.confidence ?? "Unknown").slice(0, 30) }));
  } catch { return Response.json({ error: "Could not read the current recommendation details. Refresh the page and try again." }, { status: 400 });
  }
  const prompt = [
    "You are Vexomera's inventory replenishment analyst.",
    "Explain supplier-aware reorder decisions using only supplied facts.",
    "Highlight supplier lead time, MOQ, order multiples, unit cost and uncertainty.",
    "Never invent supplier facts or claim a purchase order was placed.",
    "If supplier profiles are missing, explicitly say so.",
    JSON.stringify({ currentPageRecommendations: recommendations, instruction: "Explain the highest-priority reorder recommendations: why each quantity is suggested, how supplier lead time, MOQ and order multiple affect it, estimated cost where known, and what uncertainty or missing supplier data the merchant should verify. Clearly distinguish calculated forecast estimates from facts. Do not recommend placing orders automatically." }),
  ].join("\n\n");
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 1200 },
    }),
  });
  if (!response.ok) return Response.json({ error: "Gemini could not generate the explanation. Check the API key, model access and quota, then try again." }, { status: 502 });
  const result = await response.json();
  const explanation = result.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("\n").trim();
  return Response.json({ explanation: explanation || "Gemini returned no explanation." });
};

export const headers: HeadersFunction = (args) => boundary.headers(args);
