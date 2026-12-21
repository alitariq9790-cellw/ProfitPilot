import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { createHash } from "node:crypto";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((ch === "\n" || ch === "\r") && !quoted) { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell.trim()); cell = ""; if (row.some(Boolean)) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  return rows;
}
const clean = (value: FormDataEntryValue | null, max = 180) => String(value ?? "").trim().slice(0, max);
const money = (value: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
const dateOrNull = (value: string) => value ? new Date(value + "T12:00:00") : null;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [supplierCount, suppliers, purchaseOrders, settlements, bankTransactions, shopResponse, catalogResponse] = await Promise.all([
    prisma.supplier.count({ where: { shop: session.shop } }),
    prisma.supplier.findMany({ where: { shop: session.shop }, orderBy: { name: "asc" }, take: 200 }),
    prisma.purchaseOrder.findMany({ where: { shop: session.shop }, include: { supplier: { select: { name: true, email: true } }, lines: { orderBy: { createdAt: "asc" } } }, orderBy: { orderedAt: "desc" }, take: 100 }),
    prisma.settlementRecord.findMany({ where: { shop: session.shop }, orderBy: { settlementDate: "desc" }, take: 100 }),
    prisma.bankTransaction.findMany({ where: { shop: session.shop }, orderBy: { postedAt: "desc" }, take: 200 }),
    admin.graphql("#graphql query OperationsShopCurrency { shop { currencyCode } productVariants(first: 250) { edges { node { id sku title inventoryItem { id } product { title } } } } locations(first: 50) { edges { node { id name } } } }").then((r: Response) => r.json()).catch(() => null),
  ]);
  const currency = shopResponse?.data?.shop?.currencyCode ?? "USD";
  const openPOs = purchaseOrders.filter((po) => !["received", "cancelled"].includes(po.status));
  const outstandingPOValue = openPOs.reduce((sum, po) => sum + po.subtotal + po.freight + po.duties + po.otherCosts, 0);
  const unmatched = settlements.filter((s) => s.status !== "matched");
  const unmatchedBankTransactions = bankTransactions.filter((t) => !t.matchedPayoutRef);
  const bankMatchedCount = bankTransactions.length - unmatchedBankTransactions.length;
  const sameCurrencySettlements = settlements.filter((s) => s.currency === currency);
  const payoutExpected = sameCurrencySettlements.reduce((sum, s) => sum + s.expectedAmount, 0);
  const payoutReceived = sameCurrencySettlements.reduce((sum, s) => sum + s.receivedAmount, 0);
  const payoutVariance = payoutReceived - payoutExpected;
  const next30 = new Date(Date.now() + 30 * 86400000);
  const upcomingPOs = openPOs.filter((po) => po.expectedAt && po.expectedAt >= new Date() && po.expectedAt <= next30 && po.currency === currency);
  const upcomingCommitments = upcomingPOs.reduce((sum, po) => sum + po.subtotal + po.freight + po.duties + po.otherCosts, 0);
  const variants = catalogResponse?.data?.productVariants?.edges?.map((e: any) => ({ id: e.node.id, inventoryItemId: e.node.inventoryItem?.id, sku: e.node.sku || "", title: e.node.product?.title ? e.node.product.title + (e.node.title && e.node.title !== "Default Title" ? " · " + e.node.title : "") : e.node.title })) ?? [];
  const locations = catalogResponse?.data?.locations?.edges?.map((e: any) => e.node) ?? [];
  return { suppliers, supplierCount, purchaseOrders, settlements, bankTransactions, unmatchedBankTransactions, bankMatchedCount, variants, locations, openPOs: openPOs.length, outstandingPOValue, unmatched, payoutVariance, payoutExpected, payoutReceived, upcomingPOs: upcomingPOs.length, upcomingCommitments, currency };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = clean(form.get("intent"), 40);
  try {
    if (intent === "supplier") {
      const name = clean(form.get("name"), 120);
      const email = clean(form.get("email"), 180);
      const currency = clean(form.get("currency"), 3).toUpperCase() || "USD";
      const notes = clean(form.get("notes"), 1000);
      if (!name) throw new Error("Supplier name is required.");
      await prisma.supplier.upsert({
        where: { shop_name: { shop, name } },
        create: { shop, name, email: email || null, currency, notes: notes || null },
        update: { email: email || null, currency, notes: notes || null },
      });
      return { ok: true, message: "Supplier saved." };
    }
    if (intent === "purchase-order") {
      const supplierId = clean(form.get("supplierId"), 80);
      const reference = clean(form.get("reference"), 80);
      const currency = clean(form.get("currency"), 3).toUpperCase() || "USD";
      const freight = Number(form.get("freight") || 0);
      const duties = Number(form.get("duties") || 0);
      const otherCosts = Number(form.get("otherCosts") || 0);
      const expectedAt = dateOrNull(clean(form.get("expectedAt"), 20));
      const notes = clean(form.get("notes"), 1000);
      if (!supplierId || !reference || [freight, duties, otherCosts].some((n) => !Number.isFinite(n) || n < 0)) throw new Error("Enter a supplier, reference and valid non-negative landed costs.");
      const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, shop } });
      if (!supplier) throw new Error("Supplier not found for this Shopify store.");
      await prisma.purchaseOrder.create({ data: { shop, supplierId, reference, currency, subtotal: 0, freight, duties, otherCosts, expectedAt, notes: notes || null, status: "draft" } });
      return { ok: true, message: "Purchase order draft created. It has not been sent to the supplier." };
    }

    if (intent === "po-line") {
      const purchaseOrderId = clean(form.get("purchaseOrderId"), 80);
      const variantId = clean(form.get("variantId"), 180);
      const quantity = Number(form.get("quantity"));
      const unitCost = Number(form.get("unitCost"));
      const po = await prisma.purchaseOrder.findFirst({ where: { id: purchaseOrderId, shop } });
      if (!po || po.status !== "draft") throw new Error("Only an existing draft purchase order can be edited.");
      if (!Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitCost) || unitCost < 0) throw new Error("Enter a positive quantity and valid unit cost.");
      const variantResponse = await admin.graphql("#graphql query PurchaseOrderVariant($id: ID!) { node(id: $id) { ... on ProductVariant { id sku title inventoryItem { id } product { title } } } }", { variables: { id: variantId } });
      const variantBody = await variantResponse.json();
      const variant = variantBody.data?.node;
      if (variantBody.errors?.length || !variant?.inventoryItem?.id) throw new Error("Choose a valid Shopify product variant with inventory tracking.");
      const title = variant.product?.title ? variant.product.title + (variant.title && variant.title !== "Default Title" ? " · " + variant.title : "") : variant.title;
      await prisma.$transaction(async (tx) => {
        await tx.purchaseOrderLine.create({ data: { shop, purchaseOrderId, variantId, inventoryItemId: variant.inventoryItem.id, sku: variant.sku || null, title, quantity, unitCost } });
        const lines = await tx.purchaseOrderLine.findMany({ where: { shop, purchaseOrderId } });
        await tx.purchaseOrder.update({ where: { id: purchaseOrderId }, data: { subtotal: lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0) } });
      });
      return { ok: true, message: "Purchase-order line added." };
    }
    if (intent === "po-send") {
      const id = clean(form.get("id"), 80);
      const po = await prisma.purchaseOrder.findFirst({ where: { id, shop }, include: { supplier: true, lines: true } });
      if (!po) throw new Error("Purchase order not found.");
      if (!po.supplier.email) throw new Error("Add the supplier's email address before sending.");
      if (!po.lines.length) throw new Error("Add at least one line item before sending.");
      if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) throw new Error("Configure RESEND_API_KEY and RESEND_FROM_EMAIL in Vercel Preview environment variables first.");
      const total = po.subtotal + po.freight + po.duties + po.otherCosts;
      const textBody = [
        "Purchase order " + po.reference,
        "Supplier: " + po.supplier.name,
        "Currency: " + po.currency,
        "",
        ...po.lines.map((line) => line.title + " | SKU: " + (line.sku || "—") + " | Qty: " + line.quantity + " | Unit cost: " + line.unitCost.toFixed(2) + " | Line total: " + (line.quantity * line.unitCost).toFixed(2)),
        "",
        "Items subtotal: " + po.subtotal.toFixed(2),
        "Freight: " + po.freight.toFixed(2),
        "Duties: " + po.duties.toFixed(2),
        "Other costs: " + po.otherCosts.toFixed(2),
        "Total: " + total.toFixed(2) + " " + po.currency,
        po.expectedAt ? "Expected delivery: " + po.expectedAt.toISOString().slice(0, 10) : "",
        po.notes || "",
      ].filter(Boolean).join("\n");
      const response = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: process.env.RESEND_FROM_EMAIL, to: [po.supplier.email], subject: "Purchase Order " + po.reference, text: textBody }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.message || "Supplier email delivery failed.");
      await prisma.purchaseOrder.update({ where: { id, shop }, data: { status: "ordered", sentAt: new Date() } });
      return { ok: true, message: "Purchase order emailed to " + po.supplier.email + ". Resend message ID: " + (body.id || "accepted") + "." };
    }
    if (intent === "po-receive") {
      const purchaseOrderId = clean(form.get("purchaseOrderId"), 80);
      const lineId = clean(form.get("lineId"), 80);
      const locationId = clean(form.get("locationId"), 180);
      const quantity = Number(form.get("quantity"));
      const po = await prisma.purchaseOrder.findFirst({ where: { id: purchaseOrderId, shop }, include: { lines: true } });
      const line = po?.lines.find((item) => item.id === lineId);
      if (!po || !line) throw new Error("Purchase-order line not found for this store.");
      if (!["ordered", "partially_received"].includes(po.status)) throw new Error("Only ordered purchase orders can be received.");
      const remaining = line.quantity - line.receivedQuantity;
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > remaining) throw new Error("Enter a receipt quantity between 1 and " + remaining + ".");
      if (!locationId || !line.inventoryItemId) throw new Error("A Shopify inventory location and linked variant are required.");
      const stable = createHash("sha256").update(shop + ":" + line.id + ":" + line.receivedQuantity + ":" + quantity + ":" + locationId).digest("hex");
      const idempotencyKey = stable.slice(0, 8) + "-" + stable.slice(8, 12) + "-4" + stable.slice(13, 16) + "-a" + stable.slice(17, 20) + "-" + stable.slice(20, 32);
      const prior = await prisma.purchaseOrderReceipt.findUnique({ where: { idempotencyKey } });
      if (prior) throw new Error("This receipt was already submitted; refresh before recording another receipt.");
      const receipt = await prisma.purchaseOrderReceipt.create({ data: { shop, purchaseOrderId, lineId, quantity, locationId, idempotencyKey } });
      try {
        const response = await admin.graphql(`#graphql
          mutation ReceivePurchaseOrder($input: InventoryAdjustQuantitiesInput!, $idempotencyKey: String!) {
            inventoryAdjustQuantities(input: $input) @idempotent(key: $idempotencyKey) {
              userErrors { field message }
              inventoryAdjustmentGroup { id createdAt }
            }
          }`, { variables: { idempotencyKey, input: { reason: "received", name: "available", referenceDocumentUri: "profitpilot://purchase-orders/" + po.reference, changes: [{ delta: quantity, inventoryItemId: line.inventoryItemId, locationId }] } } });
        const body = await response.json();
        const errors = body.data?.inventoryAdjustQuantities?.userErrors || body.errors || [];
        if (errors.length) throw new Error(errors.map((e) => e.message).join("; "));
        const groupId = body.data?.inventoryAdjustQuantities?.inventoryAdjustmentGroup?.id || null;
        await prisma.$transaction(async (tx) => {
          await tx.purchaseOrderReceipt.update({ where: { id: receipt.id }, data: { inventoryAdjustmentId: groupId } });
          const updatedLine = await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { receivedQuantity: { increment: quantity } } });
          const allLines = await tx.purchaseOrderLine.findMany({ where: { shop, purchaseOrderId } });
          const fullyReceived = allLines.every((item) => item.id === updatedLine.id ? updatedLine.receivedQuantity >= item.quantity : item.receivedQuantity >= item.quantity);
          await tx.purchaseOrder.update({ where: { id: purchaseOrderId }, data: { status: fullyReceived ? "received" : "partially_received", ...(fullyReceived ? { receivedAt: new Date() } : {}) } });
        });
        return { ok: true, message: "Received " + quantity + " unit(s) of " + line.title + " into Shopify inventory." };
      } catch (error) {
        await prisma.purchaseOrderReceipt.deleteMany({ where: { id: receipt.id, inventoryAdjustmentId: null } });
        throw error;
      }
    }
    if (intent === "po-status") {
      const id = clean(form.get("id"), 80);
      const status = clean(form.get("status"), 30);
      if (!["draft", "ordered", "cancelled"].includes(status)) throw new Error("Receipt statuses are updated only after Shopify inventory has been adjusted.");
      const result = await prisma.purchaseOrder.updateMany({ where: { id, shop }, data: { status } });
      if (!result.count) throw new Error("Purchase order not found.");
      return { ok: true, message: "Purchase order status updated." };
    }
    if (intent === "settlement") {
      const channel = clean(form.get("channel"), 60);
      const externalRef = clean(form.get("externalRef"), 120);
      const currency = clean(form.get("currency"), 3).toUpperCase() || "USD";
      const expectedAmount = Number(form.get("expectedAmount"));
      const receivedAmount = Number(form.get("receivedAmount"));
      const settlementDate = dateOrNull(clean(form.get("settlementDate"), 20)) ?? new Date();
      const notes = clean(form.get("notes"), 1000);
      if (!channel || !externalRef || ![expectedAmount, receivedAmount].every((n) => Number.isFinite(n) && n >= 0)) throw new Error("Enter a channel, payout reference and valid expected and received amounts.");
      const difference = Math.abs(receivedAmount - expectedAmount);
      const status = difference < 0.01 ? "matched" : receivedAmount < expectedAmount ? "short" : "over";
      await prisma.settlementRecord.upsert({
        where: { shop_channel_externalRef: { shop, channel, externalRef } },
        create: { shop, channel, externalRef, currency, expectedAmount, receivedAmount, settlementDate, status, notes: notes || null },
        update: { currency, expectedAmount, receivedAmount, settlementDate, status, notes: notes || null },
      });
      return { ok: true, message: status === "matched" ? "Payout recorded as matched." : `Payout recorded for review (${status}).` };
    }
    if (intent === "settlement-import") {
      const file: any = form.get("file");
      if (!file || typeof file.text !== "function" || !String(file.name ?? "").toLowerCase().endsWith(".csv")) throw new Error("Choose a payout CSV file.");
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The payout CSV has no data rows.");
      const headers = parsed[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const index = (...names: string[]) => headers.findIndex((h) => names.includes(h));
      const channelIndex = index("channel","provider","source","paymentprovider");
      const refIndex = index("payoutid","payoutreference","reference","externalref","transactionid");
      const expectedIndex = index("expectedamount","expected","grossamount","payoutamount");
      const receivedIndex = index("receivedamount","received","netamount","bankamount","amount");
      const dateIndex = index("date","settlementdate","payoutdate");
      const currencyIndex = index("currency","currencycode");
      if (refIndex < 0 || receivedIndex < 0) throw new Error("CSV needs a payout reference and received/amount column. Expected amount is optional.");
      const rows = parsed.slice(1, 501);
      let imported = 0;
      for (const cells of rows) {
        const channel = channelIndex >= 0 ? String(cells[channelIndex] ?? "").trim().slice(0,60) : "Imported payout";
        const externalRef = String(cells[refIndex] ?? "").trim().slice(0,120);
        const receivedAmount = Number(String(cells[receivedIndex] ?? "").replace(/[$, ]/g,""));
        const expectedRaw = expectedIndex >= 0 ? String(cells[expectedIndex] ?? "").trim() : "";
        const expectedAmount = expectedRaw ? Number(expectedRaw.replace(/[$, ]/g,"")) : receivedAmount;
        const currency = currencyIndex >= 0 ? String(cells[currencyIndex] ?? "").trim().toUpperCase().slice(0,3) : "USD";
        const dateText = dateIndex >= 0 ? String(cells[dateIndex] ?? "").trim() : "";
        const settlementDate = dateText ? new Date(dateText) : new Date();
        if (!externalRef || !Number.isFinite(receivedAmount) || receivedAmount < 0 || !Number.isFinite(expectedAmount) || expectedAmount < 0 || Number.isNaN(settlementDate.getTime())) continue;
        const status = Math.abs(receivedAmount - expectedAmount) < 0.01 ? "matched" : receivedAmount < expectedAmount ? "short" : "over";
        await prisma.settlementRecord.upsert({
          where: { shop_channel_externalRef: { shop, channel, externalRef } },
          create: { shop, channel, externalRef, currency: currency || "USD", expectedAmount, receivedAmount, settlementDate, status, notes: "Imported from payout CSV" },
          update: { currency: currency || "USD", expectedAmount, receivedAmount, settlementDate, status, notes: "Updated from payout CSV" },
        });
        imported++;
      }
      if (!imported) throw new Error("No valid payout rows found. Check your reference, amount and date columns.");
      return { ok: true, message: `Imported or updated ${imported} payout records. ${rows.length > 500 ? "Only the first 500 data rows were processed." : ""}` };
    }
    if (intent === "bank-import") {
      const file: any = form.get("file");
      if (!file || typeof file.text !== "function" || !String(file.name ?? "").toLowerCase().endsWith(".csv")) throw new Error("Choose a bank statement CSV file.");
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The bank CSV has no data rows.");
      const headers = parsed[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const index = (...names: string[]) => headers.findIndex((h) => names.includes(h));
      const idIndex = index("transactionid","externalid","reference","transactionreference","id");
      const amountIndex = index("amount","netamount","credit","deposit");
      const dateIndex = index("date","postedat","transactiondate","postingdate");
      const currencyIndex = index("currency","currencycode");
      const descriptionIndex = index("description","details","memo","narrative");
      const providerIndex = index("provider","bank","account");
      if (idIndex < 0 || amountIndex < 0 || dateIndex < 0) throw new Error("Bank CSV needs transaction ID/reference, amount and date columns.");
      const rows = parsed.slice(1, 1001);
      let imported = 0, skipped = 0;
      for (const cells of rows) {
        const externalId = String(cells[idIndex] ?? "").trim().slice(0,180);
        const amount = Number(String(cells[amountIndex] ?? "").replace(/[$, ]/g,"").trim());
        const date = new Date(String(cells[dateIndex] ?? "").trim());
        const currency = String(currencyIndex >= 0 ? cells[currencyIndex] ?? "" : "USD").trim().toUpperCase();
        if (!externalId || !Number.isFinite(amount) || !Number.isFinite(date.getTime())) { skipped++; continue; }
        const provider = String(providerIndex >= 0 ? cells[providerIndex] ?? "Bank CSV" : "Bank CSV").trim().slice(0,80) || "Bank CSV";
        const description = String(descriptionIndex >= 0 ? cells[descriptionIndex] ?? "" : "").slice(0,500) || null;
        await prisma.bankTransaction.upsert({
          where: { shop_provider_externalId: { shop, provider, externalId } },
          create: { shop, provider, externalId, amount, currency: currency.length === 3 ? currency : "USD", description, postedAt: date },
          update: { amount, currency: currency.length === 3 ? currency : "USD", description, postedAt: date },
        });
        imported++;
      }
      if (!imported) throw new Error("No valid bank transactions found.");
      return { ok: true, message: "Imported or updated " + imported + " bank transactions; skipped " + skipped + " invalid rows." };
    }
    if (intent === "bank-match-manual") {
      const bankTransactionId = clean(form.get("bankTransactionId"), 80);
      const settlementId = clean(form.get("settlementId"), 80);
      const [bank, payout] = await Promise.all([
        prisma.bankTransaction.findFirst({ where: { id: bankTransactionId, shop, matchedPayoutRef: null } }),
        prisma.settlementRecord.findFirst({ where: { id: settlementId, shop } }),
      ]);
      if (!bank || !payout) throw new Error("Choose an unmatched bank transaction and a payout from this store.");
      if (bank.currency !== payout.currency) throw new Error("Currency mismatch. Convert and reconcile this transaction separately.");
      const payoutRef = payout.channel + "::" + payout.externalRef;
      const existingLink = await prisma.bankTransaction.findFirst({
        where: { shop, matchedPayoutRef: payoutRef, id: { not: bank.id } },
        select: { id: true, externalId: true },
      });
      if (existingLink) throw new Error("This payout is already linked to bank transaction " + existingLink.externalId + ". Review that link before assigning another transaction.");
      const claimed = await prisma.bankTransaction.updateMany({
        where: { id: bank.id, shop, matchedPayoutRef: null },
        data: { matchedPayoutRef: payoutRef },
      });
      if (!claimed.count) throw new Error("This bank transaction was matched in another request. Refresh and try again.");
      const exact = Math.abs(bank.amount - payout.receivedAmount) < 0.01;
      if (exact && Math.abs(payout.receivedAmount - payout.expectedAmount) < 0.01) {
        await prisma.settlementRecord.updateMany({
          where: { id: payout.id, shop },
          data: { status: "matched", notes: [payout.notes, "Manually matched to bank transaction " + bank.externalId].filter(Boolean).join(" | ").slice(0, 1000) },
        });
      } else {
        await prisma.settlementRecord.updateMany({
          where: { id: payout.id, shop },
          data: { status: "needs_review", notes: [payout.notes, "Linked to bank transaction " + bank.externalId + "; amount or payout variance still needs review."].filter(Boolean).join(" | ").slice(0, 1000) },
        });
      }
      return { ok: true, message: exact ? "Bank transaction linked to payout." : "Bank transaction linked, but the amount difference remains flagged for review." };
    }
    if (intent === "bank-match") {
      const [bankRows, payoutRows, alreadyMatched] = await Promise.all([
        prisma.bankTransaction.findMany({ where: { shop, matchedPayoutRef: null }, orderBy: { postedAt: "asc" }, take: 1000 }),
        prisma.settlementRecord.findMany({ where: { shop }, orderBy: { settlementDate: "asc" }, take: 1000 }),
        prisma.bankTransaction.findMany({ where: { shop, matchedPayoutRef: { not: null } }, select: { matchedPayoutRef: true } }),
      ]);
      const usedRefs = new Set(alreadyMatched.map(x => x.matchedPayoutRef));
      let matched = 0, ambiguous = 0;
      for (const bank of bankRows) {
        const candidates = payoutRows.filter(p => !usedRefs.has(p.externalRef) && !usedRefs.has(p.channel + "::" + p.externalRef) && p.currency === bank.currency && Math.abs(p.receivedAmount - bank.amount) < 0.01 && Math.abs(p.settlementDate.getTime() - bank.postedAt.getTime()) <= 5 * 86400000);
        if (candidates.length !== 1) { if (candidates.length > 1) ambiguous++; continue; }
        const payout = candidates[0];
        const claimed = await prisma.bankTransaction.updateMany({ where: { id: bank.id, shop, matchedPayoutRef: null }, data: { matchedPayoutRef: payout.channel + "::" + payout.externalRef } });
        if (!claimed.count) continue;
        usedRefs.add(payout.externalRef); usedRefs.add(payout.channel + "::" + payout.externalRef);
        if (Math.abs(payout.receivedAmount - payout.expectedAmount) < 0.01) await prisma.settlementRecord.updateMany({ where: { id: payout.id, shop }, data: { status: "matched", notes: [payout.notes, "Matched to bank transaction " + bank.externalId].filter(Boolean).join(" | ").slice(0,1000) } });
        matched++;
      }
      return { ok: true, message: "Matched " + matched + " bank transactions to unique payout records. " + ambiguous + " ambiguous matches were left for manual review." };
    }
    if (intent === "settlement-status") {
      const id = clean(form.get("id"), 80);
      const status = clean(form.get("status"), 30);
      if (!["matched", "needs_review"].includes(status)) throw new Error("Invalid reconciliation status.");
      const result = await prisma.settlementRecord.updateMany({ where: { id, shop }, data: { status } });
      if (!result.count) throw new Error("Payout record not found.");
      return { ok: true, message: "Payout review status updated." };
    }
    return { ok: false, message: "Unknown operations action." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not save this record." };
  }
};

export default function Operations() {
  const d = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="Suppliers, purchasing & payouts">
    {result && <s-section><s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner></s-section>}
    <s-section><s-banner tone="info" heading="Merchant-controlled operations">Manage supplier records, draft purchase orders and reconcile payout amounts. Records are isolated to this Shopify store. Purchase orders are not emailed or sent, inventory is not changed, and payout data is entered or updated by you; no payment provider is automatically connected on this page.</s-banner></s-section>
    <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
      <s-grid-item><s-section heading="Suppliers"><s-heading>{d.supplierCount}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Open purchase orders"><s-heading>{d.openPOs}</s-heading><s-text>{money(d.outstandingPOValue,d.currency)} recorded total (currency should be consistent)</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Payouts needing review"><s-heading>{d.unmatched.length}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Net payout variance"><s-heading>{money(d.payoutVariance,d.currency)}</s-heading><s-text>Received minus expected; mixed currencies are not converted</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section heading="Cash-flow overview · store currency only"><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Expected payouts recorded"><s-heading>{money(d.payoutExpected,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Payouts received"><s-heading>{money(d.payoutReceived,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Payout variance"><s-heading>{money(d.payoutVariance,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="PO commitments due in 30 days"><s-heading>{money(d.upcomingCommitments,d.currency)}</s-heading><s-text>{d.upcomingPOs} purchase orders with expected delivery dates</s-text></s-section></s-grid-item></s-grid><s-paragraph>This is a partial cash planning view from manually recorded payouts and purchase orders. It is not a bank balance or a complete cash-flow forecast. Only records in the Shopify store currency are included in payout totals.</s-paragraph></s-section>
    <s-section heading="Add or update supplier">
      <Form method="post"><input type="hidden" name="intent" value="supplier"/><s-stack direction="block" gap="base">
        <s-text-field label="Supplier name" name="name" required/><s-text-field label="Email (optional)" name="email" type="email"/><s-text-field label="Supplier currency" name="currency" value={d.currency} maxlength="3"/><s-text-field label="Notes" name="notes"/><s-button submit variant="primary">Save supplier</s-button>
      </s-stack></Form>
      {d.suppliers.length > 0 && <s-table><s-table-header-row><s-table-header>Supplier</s-table-header><s-table-header>Email</s-table-header><s-table-header>Currency</s-table-header></s-table-header-row><s-table-body>{d.suppliers.map((s) => <s-table-row key={s.id}><s-table-cell>{s.name}</s-table-cell><s-table-cell>{s.email || "—"}</s-table-cell><s-table-cell>{s.currency}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section heading="Create purchase-order draft">
      {d.suppliers.length === 0 ? <s-paragraph>Add a supplier before creating a purchase order.</s-paragraph> : <Form method="post"><input type="hidden" name="intent" value="purchase-order"/><s-stack direction="block" gap="base">
        <s-select label="Supplier" name="supplierId" required>{d.suppliers.map((s) => <s-option key={s.id} value={s.id}>{s.name}</s-option>)}</s-select>
        <s-text-field label="PO reference" name="reference" required/><s-text-field label="Currency" name="currency" value={d.currency} maxlength="3"/>
        <s-paragraph>Add line items after creating the draft. The items subtotal is calculated from saved lines.</s-paragraph><s-number-field label="Freight" name="freight" min="0" step="0.01"/><s-number-field label="Duties" name="duties" min="0" step="0.01"/><s-number-field label="Other landed costs" name="otherCosts" min="0" step="0.01"/>
        <s-date-field label="Expected delivery" name="expectedAt"/><s-text-field label="Notes" name="notes"/><s-button submit variant="primary">Create draft PO</s-button>
      </s-stack></Form>}
    </s-section>
    <s-section heading="Purchase orders">
      {d.purchaseOrders.length === 0 ? <s-paragraph>No purchase orders yet.</s-paragraph> : d.purchaseOrders.map((po) => <s-section key={po.id} heading={po.reference + " · " + po.supplier.name}>
        <s-badge tone={po.status === "received" ? "success" : "info"}>{po.status}</s-badge>
        <s-paragraph>Total landed cost: {money(po.subtotal+po.freight+po.duties+po.otherCosts,po.currency)} · Expected: {po.expectedAt ? new Date(po.expectedAt).toLocaleDateString() : "Not set"}{po.sentAt ? " · Emailed: " + new Date(po.sentAt).toLocaleDateString() : ""}</s-paragraph>
        {po.lines.length > 0 && <s-table><s-table-header-row><s-table-header>Item / SKU</s-table-header><s-table-header>Ordered</s-table-header><s-table-header>Received</s-table-header><s-table-header>Unit cost</s-table-header><s-table-header>Receive into Shopify</s-table-header></s-table-header-row><s-table-body>{po.lines.map((line) => <s-table-row key={line.id}><s-table-cell>{line.title}{line.sku ? " · " + line.sku : ""}</s-table-cell><s-table-cell>{line.quantity}</s-table-cell><s-table-cell>{line.receivedQuantity}</s-table-cell><s-table-cell>{money(line.unitCost,po.currency)}</s-table-cell><s-table-cell>{line.receivedQuantity < line.quantity && po.status !== "draft" && d.locations.length > 0 ? <Form method="post"><input type="hidden" name="intent" value="po-receive"/><input type="hidden" name="purchaseOrderId" value={po.id}/><input type="hidden" name="lineId" value={line.id}/><s-stack direction="block" gap="small"><s-number-field label="Qty received" name="quantity" min="1" max={line.quantity-line.receivedQuantity} step="1" required/><s-select label="Shopify location" name="locationId" required>{d.locations.map((loc) => <s-option key={loc.id} value={loc.id}>{loc.name}</s-option>)}</s-select><s-button submit variant="primary">Receive &amp; update stock</s-button></s-stack></Form> : line.receivedQuantity >= line.quantity ? "Complete" : po.status === "draft" ? "Send PO first" : "No Shopify locations found"}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
        {po.status === "draft" && <Form method="post"><input type="hidden" name="intent" value="po-line"/><input type="hidden" name="purchaseOrderId" value={po.id}/><s-stack direction="inline" gap="base"><s-select label="Shopify product variant" name="variantId" required>{d.variants.map((v) => <s-option key={v.id} value={v.id}>{v.title}{v.sku ? " · " + v.sku : ""}</s-option>)}</s-select><s-number-field label="Quantity" name="quantity" min="1" step="1" required/><s-number-field label={"Unit cost (" + po.currency + ")"} name="unitCost" min="0" step="0.01" required/><s-button submit>Add line</s-button></s-stack></Form>}
        {po.status === "draft" && <Form method="post"><input type="hidden" name="intent" value="po-send"/><input type="hidden" name="id" value={po.id}/><s-button submit variant="primary" disabled={!po.supplier.email || po.lines.length === 0}>Email purchase order to supplier</s-button></Form>}
        <Form method="post"><input type="hidden" name="intent" value="po-status"/><input type="hidden" name="id" value={po.id}/><s-stack direction="inline" gap="base"><s-select label="Status" name="status" value={po.status}><s-option value="draft">Draft</s-option><s-option value="ordered">Ordered</s-option><s-option value="cancelled">Cancelled</s-option></s-select><s-button submit>Update status</s-button></s-stack></Form>
      </s-section>)}
    </s-section>
    <s-section heading="Import payout CSV"><Form method="post" encType="multipart/form-data"><input type="hidden" name="intent" value="settlement-import"/><s-stack direction="block" gap="base"><input type="file" name="file" accept=".csv,text/csv" required/><s-button submit>Import payout CSV</s-button></s-stack></Form><s-paragraph>Required columns: payout reference and received amount. Optional: expected amount, channel/provider, currency and settlement date. Imports are capped at 500 rows per file. Missing expected amounts are set equal to received and marked matched, so use a provider export with expected amounts for meaningful variance checks.</s-paragraph></s-section>
    <s-section heading="Import bank statement"><Form method="post" encType="multipart/form-data"><input type="hidden" name="intent" value="bank-import"/><s-stack direction="block" gap="base"><input type="file" name="file" accept=".csv,text/csv" required/><s-button submit>Import bank CSV</s-button></s-stack></Form><s-paragraph>Required columns: transaction ID/reference, amount and date. Optional: currency, description, provider/bank. Imports are capped at 1,000 rows; repeated references update existing records.</s-paragraph><Form method="post"><input type="hidden" name="intent" value="bank-match"/><s-button submit variant="primary">Auto-match bank transactions</s-button></Form><s-paragraph>{d.bankMatchedCount} bank transactions matched · {d.unmatchedBankTransactions.length} unmatched.</s-paragraph></s-section>
    <s-section heading="Unmatched bank transactions · manual review">
      {d.unmatchedBankTransactions.length === 0 ? <s-paragraph>There are no unmatched bank transactions in the latest imported records.</s-paragraph> : <s-table><s-table-header-row><s-table-header>Bank transaction</s-table-header><s-table-header>Amount</s-table-header><s-table-header>Date</s-table-header><s-table-header>Link to payout</s-table-header></s-table-header-row><s-table-body>{d.unmatchedBankTransactions.slice(0, 50).map((bank) => <s-table-row key={bank.id}><s-table-cell>{bank.provider} · {bank.externalId}{bank.description ? " — " + bank.description : ""}</s-table-cell><s-table-cell>{money(bank.amount, bank.currency)}</s-table-cell><s-table-cell>{new Date(bank.postedAt).toLocaleDateString()}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="bank-match-manual"/><input type="hidden" name="bankTransactionId" value={bank.id}/><s-stack direction="block" gap="small"><s-select label="Payout record" name="settlementId" required><s-option value="">Select payout</s-option>{d.settlements.filter((p) => p.currency === bank.currency).map((p) => <s-option key={p.id} value={p.id}>{p.channel} · {p.externalRef} · {money(p.receivedAmount,p.currency)}</s-option>)}</s-select><s-button submit>Link transaction</s-button></s-stack></Form></s-table-cell></s-table-row>)}</s-table-body></s-table>}
      <s-paragraph>Showing up to 50 unmatched transactions. Manual links with amount differences remain flagged for review.</s-paragraph>
    </s-section>
    <s-section heading="Record Shopify / payment-provider payout">
      <Form method="post"><input type="hidden" name="intent" value="settlement"/><s-stack direction="block" gap="base">
        <s-text-field label="Channel (e.g. Shopify Payments, PayPal)" name="channel" required/><s-text-field label="Payout reference" name="externalRef" required/><s-text-field label="Currency" name="currency" value={d.currency} maxlength="3"/>
        <s-number-field label="Expected payout" name="expectedAmount" min="0" step="0.01" required/><s-number-field label="Amount received" name="receivedAmount" min="0" step="0.01" required/><s-date-field label="Settlement date" name="settlementDate"/><s-text-field label="Notes" name="notes"/><s-button submit variant="primary">Reconcile payout</s-button>
      </s-stack></Form>
    </s-section>
    <s-section heading="Payout reconciliation history">
      {d.settlements.length === 0 ? <s-paragraph>No payout records yet. Add the expected payout and bank-received amount to begin reconciliation.</s-paragraph> : <s-table><s-table-header-row><s-table-header>Channel / reference</s-table-header><s-table-header>Date</s-table-header><s-table-header>Expected</s-table-header><s-table-header>Received</s-table-header><s-table-header>Variance</s-table-header><s-table-header>Status</s-table-header></s-table-header-row><s-table-body>{d.settlements.map((p) => <s-table-row key={p.id}><s-table-cell>{p.channel} · {p.externalRef}</s-table-cell><s-table-cell>{new Date(p.settlementDate).toLocaleDateString()}</s-table-cell><s-table-cell>{money(p.expectedAmount,p.currency)}</s-table-cell><s-table-cell>{money(p.receivedAmount,p.currency)}</s-table-cell><s-table-cell>{money(p.receivedAmount-p.expectedAmount,p.currency)}</s-table-cell><s-table-cell><Form method="post"><input type="hidden" name="intent" value="settlement-status"/><input type="hidden" name="id" value={p.id}/><s-select label="Review status" name="status" value={p.status}><s-option value="needs_review">Needs review</s-option><s-option value="matched">Matched</s-option></s-select><s-button submit>Save</s-button></Form>{p.status}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
    </s-section>
    <s-section slot="aside" heading="Bank reconciliation"><s-paragraph>Import a bank CSV and run auto-match. Matching requires the exact received amount, same currency, a unique payout reference and a date within five days. Ambiguous or unmatched items are left for manual review. This is statement-file reconciliation, not a live bank feed; no bank login or credentials are collected.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
