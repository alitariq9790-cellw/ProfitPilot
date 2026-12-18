import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
export async function loader({ request }: LoaderFunctionArgs) {
  const reference = new URL(request.url).searchParams.get("reference");
  const subscription = reference ? await prisma.billingSubscription.findUnique({ where: { reference }, select: { status: true, planCode: true, customerEmail: true } }) : null;
  return Response.json({ subscription });
}
export default function BillingSuccess() {
  const { subscription } = useLoaderData<typeof loader>();
  return <main style={{ minHeight: "100vh", background: "#0c1020", color: "#f7f7fb", display: "grid", placeItems: "center", padding: 24, fontFamily: "Inter,system-ui,sans-serif" }}><section style={{ maxWidth: 560, textAlign: "center", background: "#151b2d", border: "1px solid #343b55", borderRadius: 18, padding: 36 }}>
    <h1>{subscription?.status === "ACTIVE" ? "Subscription activated" : "Authorization submitted"}</h1>
    <p style={{ color: "#aeb4c7" }}>{subscription?.status === "ACTIVE" ? `Your ${subscription.planCode} subscription is active.` : "We are waiting for Safepay's verified subscription webhook. A browser redirect alone does not activate a subscription."}</p>
    <a href="/billing" style={{ color: "#b6a9ff" }}>Return to billing</a>
  </section></main>;
}
