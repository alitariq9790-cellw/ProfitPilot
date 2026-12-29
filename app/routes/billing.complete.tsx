import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const reference = new URL(request.url).searchParams.get("reference");
  const subscription = reference
    ? await prisma.billingSubscription.findUnique({ where: { reference }, select: { status: true } })
    : null;
  return Response.json({ status: subscription?.status || "PENDING" });
}

export default function BillingComplete() {
  return <main style={{ maxWidth: 680, margin: "80px auto", padding: 24, color: "#173354", fontFamily: "Inter,system-ui,sans-serif" }}>
    <h1>Payment submitted</h1>
    <p>Safepay is confirming your subscription. Access is activated only after ProfitPilot receives a verified successful-payment webhook.</p>
    <a href="/account/login">Continue to sign in</a>
  </main>;
}
