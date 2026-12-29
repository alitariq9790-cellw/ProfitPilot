import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
export async function loader({ request }: LoaderFunctionArgs) {
  const reference = new URL(request.url).searchParams.get("reference");
  const subscription = reference ? await prisma.billingSubscription.findUnique({ where: { reference }, select: { status: true, planCode: true, customerEmail: true } }) : null;
  return { subscription };
}
export default function BillingSuccess() {
  const { subscription } = useLoaderData<typeof loader>();
  return <main style={{ minHeight: "100vh", background: "#ffffff", color: "#173354", display: "grid", placeItems: "center", padding: 24, fontFamily: "Inter,system-ui,sans-serif" }}><section style={{ maxWidth: 560, textAlign: "center", background: "#ffffff", border: "1px solid #d8e1ed", borderRadius: 18, padding: 36 }}>
    <h1>{subscription?.status === "ACTIVE" ? "Subscription activated" : "Authorization submitted"}</h1>
    <p style={{ color: "#536985" }}>{subscription?.status === "ACTIVE" ? `Your ${subscription.planCode} subscription is active.` : "We are waiting for Safepay's verified subscription webhook. A browser redirect alone does not activate a subscription."}</p>
    <a href="/billing" style={{ color: "#244f83" }}>Return to billing</a>
  </section></main>;
}
