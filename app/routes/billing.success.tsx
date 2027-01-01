import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const reference = new URL(request.url).searchParams.get("reference");
  const subscription = reference
    ? await prisma.billingSubscription.findUnique({
        where: { reference },
        select: { status: true, planCode: true, customerEmail: true },
      })
    : null;
  return Response.json({ subscription });
}

export default function BillingSuccess() {
  const { subscription } = useLoaderData<typeof loader>();
  const active = subscription?.status === "ACTIVE";
  const planName = subscription?.planCode === "foundation"
    ? "Foundation"
    : subscription?.planCode === "automate"
      ? "Automate"
      : subscription?.planCode ?? "your selected plan";

  return (
    <main style={{ minHeight: "100vh", background: "#0c1020", color: "#f7f7fb", display: "grid", placeItems: "center", padding: 24, fontFamily: "Inter,system-ui,sans-serif" }}>
      <section style={{ maxWidth: 560, width: "100%", textAlign: "center", background: "#151b2d", border: "1px solid #343b55", borderRadius: 18, padding: 36 }}>
        <h1>{active ? "Subscription activated" : "Subscription verification pending"}</h1>
        {subscription ? (
          <>
            <p style={{ color: "#aeb4c7" }}>
              Selected plan: <strong style={{ color: "#f7f7fb" }}>{planName}</strong>
            </p>
            <p style={{ color: "#aeb4c7" }}>
              {active
                ? "Your plan is active. Continue to connect your Shopify store. You will not be asked to choose a plan again."
                : "We are waiting for Safepay's verified subscription confirmation. Your selected plan is saved, so you do not need to select it again. A browser redirect alone does not activate a subscription."}
            </p>
            {subscription.customerEmail && <p style={{ color: "#7f879e", fontSize: 13 }}>Account email: {subscription.customerEmail}</p>}
          </>
        ) : (
          <p style={{ color: "#aeb4c7" }}>We could not find this subscription reference. Please contact support before starting another checkout.</p>
        )}
        {active ? (
          <a href="/auth/login" style={{ display: "inline-block", marginTop: 18, padding: "13px 20px", borderRadius: 9, background: "#a99bff", color: "#111326", fontWeight: 800, textDecoration: "none" }}>
            Connect Shopify store →
          </a>
        ) : (
          <a href="/" style={{ display: "inline-block", marginTop: 18, color: "#b6a9ff", textDecoration: "none" }}>
            Return to Vexomera home
          </a>
        )}
      </section>
    </main>
  );
}
