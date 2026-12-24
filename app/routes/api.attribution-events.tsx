import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createHash, createHmac } from "node:crypto";
import { resolveAttributionClientIp } from "../lib/attribution-ingestion.server";
import prisma from "../db.server";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
const MAX_BODY = 8_192;
const WINDOW_MS = 60_000;
const MAX_GLOBAL_PER_SOURCE = 300;
const MAX_PER_SOURCE = 60;
const MAX_PER_STORE = 600;

export const loader = async ({ request }: LoaderFunctionArgs) => request.method === "OPTIONS"
  ? new Response(null, { status: 204, headers: cors })
  : new Response("Method not allowed", { status: 405, headers: { ...cors, Allow: "POST, OPTIONS" } });

async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: true }).decode(merged);
}

function hmac(value: string) {
  const secret = process.env.APP_ENCRYPTION_KEY;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new Error("APP_ENCRYPTION_KEY must be a 32-byte hex value.");
  const derivedKey = createHmac("sha256", Buffer.from(secret, "hex")).update("softmarket:attribution-rate-limit:v1").digest();
  return createHmac("sha256", derivedKey).update(value).digest("hex");
}

async function rateLimit(shop: string, baseKey: string, max: number) {
  const now = new Date();
  const windowStart = new Date(Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS);
  const expiresAt = new Date(windowStart.getTime() + WINDOW_MS * 2);
  // Window is part of the primary key, so concurrent requests cannot reset a live bucket.
  const key = hmac(`${baseKey}:${windowStart.getTime()}`);
  const row = await prisma.apiRateLimit.upsert({
    where: { key },
    create: { key, shop, count: 1, windowStart, expiresAt },
    update: { count: { increment: 1 } },
  });
  return row.count <= max;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...cors, Allow: "POST, OPTIONS" } });
  if (!/^text\\/plain(?:;|$)/i.test(request.headers.get("content-type") || "")) return new Response("Unsupported content type", { status: 415, headers: cors });
  try {
    const raw = await readBoundedBody(request, MAX_BODY);
    if (raw === null) return new Response("Payload too large or empty", { status: 413, headers: cors });
    let body: any;
    try { body = JSON.parse(raw); } catch { return new Response("Invalid JSON", { status: 400, headers: cors }); }
    if (!body || typeof body.token !== "string" || !/^[a-f0-9]{64}$/i.test(body.token) || typeof body.eventId !== "string" || body.eventId.length < 1 || body.eventId.length > 200 || typeof body.clientId !== "string" || body.clientId.length < 1 || body.clientId.length > 200) return new Response("Invalid event", { status: 400, headers: cors });

    const source = resolveAttributionClientIp(request.headers);
    const tokenHash = createHash("sha256").update(body.token).digest("hex");
    // Apply IP limits only when a trusted proxy address is present. Treating
    // missing IP headers as the literal "unknown" throttles every visitor together.
    if (source && !(await rateLimit("__global__", `global-source:${source}`, MAX_GLOBAL_PER_SOURCE))) {
      return new Response("Rate limit exceeded", { status: 429, headers: { ...cors, "Retry-After": "60" } });
    }
    const config = await prisma.attributionPixelConfig.findUnique({ where: { publicToken: body.token } });
    if (!config || config.status !== "active") return new Response("Unauthorized", { status: 401, headers: cors });

    if (
      (source && !(await rateLimit(config.shop, `source:${tokenHash}:${source}`, MAX_PER_SOURCE))) ||
      !(await rateLimit(config.shop, `store:${tokenHash}`, MAX_PER_STORE))
    ) {
      return new Response("Rate limit exceeded", { status: 429, headers: { ...cors, "Retry-After": "60" } });
    }

    const allowed = new Set(["page_viewed", "product_viewed", "collection_viewed", "search_submitted", "cart_viewed", "checkout_started", "checkout_completed"]);
    if (!allowed.has(body.eventName)) return new Response("Unsupported event", { status: 400, headers: cors });
    const occurredAt = new Date(body.occurredAt);
    if (Number.isNaN(occurredAt.getTime()) || occurredAt.getTime() > Date.now() + 5 * 60_000 || occurredAt.getTime() < Date.now() - 400 * 86400_000) return new Response("Invalid event timestamp", { status: 400, headers: cors });
    const clean = (v: unknown, max = 500) => typeof v === "string" ? v.slice(0, max) : null;
    const orderId = typeof body.orderId === "string" && body.orderId.length <= 200 ? (body.orderId.startsWith("gid://") ? body.orderId : `gid://shopify/Order/${body.orderId}`) : null;
    await prisma.attributionTouchpoint.create({ data: {
      shop: config.shop, eventId: body.eventId, clientId: body.clientId, orderId, eventName: body.eventName,
      url: clean(body.url, 2000), referrer: clean(body.referrer, 1000), utmSource: clean(body.utmSource, 200),
      utmMedium: clean(body.utmMedium, 200), utmCampaign: clean(body.utmCampaign, 300), occurredAt,
    } });
    if (body.eventName === "checkout_completed" && orderId) {
      await prisma.attributionTouchpoint.updateMany({ where: { shop: config.shop, clientId: body.clientId, occurredAt: { lte: occurredAt }, orderId: null }, data: { orderId } });
    }
    return new Response(null, { status: 204, headers: cors });
  } catch (error: any) {
    if (error?.code === "P2002") return new Response(null, { status: 204, headers: cors });
    return new Response("Unable to store event", { status: 500, headers: cors });
  }
};
