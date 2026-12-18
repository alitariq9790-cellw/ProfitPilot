import { createHmac, timingSafeEqual } from "node:crypto";
import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const secret = process.env.SAFEPAY_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "Webhook is not configured." }, { status: 503 });
  const raw = await request.text();
  const signature = request.headers.get("X-SFPY-SIGNATURE") || request.headers.get("x-sfpy-signature") || "";
  const expected = createHmac("sha256", secret).update(Buffer.from(raw, "utf8")).digest("hex");
  let valid = false;
  try { const a = Buffer.from(expected, "hex"), b = Buffer.from(signature, "hex"); valid = a.length === b.length && timingSafeEqual(a, b); } catch { valid = false; }
  if (!valid) return Response.json({ error: "Invalid webhook signature." }, { status: 401 });
  let event: any;
  try { event = JSON.parse(raw); } catch { return Response.json({ error: "Invalid JSON payload." }, { status: 400 }); }
  if (!event?.id || !event?.type) return Response.json({ error: "Missing event identity." }, { status: 400 });
  try {
    await prisma.safepayWebhookEvent.create({ data: { eventId: String(event.id), eventType: String(event.type), payload: raw } });
  } catch (error: any) {
    if (error?.code === "P2002") return Response.json({ received: true, duplicate: true });
    console.error("Could not persist Safepay webhook", error);
    return Response.json({ error: "Could not persist webhook; Safepay may retry." }, { status: 500 });
  }
  // Acknowledge after durable persistence. A protected worker applies the event asynchronously.
  return Response.json({ received: true });
}
