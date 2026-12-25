import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { timingSafeEqual } from "node:crypto";
import prisma from "../db.server";
import { buildExecutiveReportHtml, isExecutiveReportDue } from "../lib/scheduled-report.server";

function authorized(request: Request) {
  const expected = process.env.CRON_SECRET || "";
  const supplied = request.headers.get("authorization") || "";
  const token = supplied.startsWith("Bearer ") ? supplied.slice(7) : "";
  return expected.length > 0 && token.length === expected.length &&
    timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

async function run(request: Request) {
  if (request.method !== "GET" && request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.REPORTS_FROM_EMAIL;
  if (!apiKey || !from) return Response.json({ error: "RESEND_API_KEY and REPORTS_FROM_EMAIL are required." }, { status: 503 });
  const now = new Date();
  const schedules = await prisma.scheduledExecutiveReport.findMany({ where: { enabled: true }, orderBy: { updatedAt: "asc" }, take: 100 });
  let sent = 0, skipped = 0, failed = 0;
  for (const schedule of schedules) {
    if (!isExecutiveReportDue(schedule.cadence, schedule.lastSentAt, now)) { skipped++; continue; }
    try {
      const snapshot = await prisma.profitTrendSnapshot.findFirst({ where: { shop: schedule.shop, rangeDays: 30 }, orderBy: { snapshotDate: "desc" } });
      if (!snapshot) {
        await prisma.scheduledExecutiveReport.update({ where: { id: schedule.id }, data: { lastError: "No saved 30-day profit snapshot is available yet." } });
        skipped++;
        continue;
      }
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from, to: [schedule.recipientEmail],
          subject: `ProfitPilot executive summary · ${schedule.shop}`,
          html: buildExecutiveReportHtml(schedule.shop, schedule.currency, snapshot),
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`Email provider returned ${response.status}: ${(await response.text()).slice(0, 400)}`);
      await prisma.scheduledExecutiveReport.update({ where: { id: schedule.id }, data: { lastSentAt: now, lastError: null } });
      sent++;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : "Unknown email delivery error.";
      await prisma.scheduledExecutiveReport.update({ where: { id: schedule.id }, data: { lastError: message } });
      failed++;
    }
  }
  return Response.json({ sent, skipped, failed });
}
export const loader = async ({ request }: LoaderFunctionArgs) => run(request);
export const action = async ({ request }: ActionFunctionArgs) => run(request);
