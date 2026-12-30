import { useEffect } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { redirect, useLoaderData, useRevalidator } from "react-router";
import prisma from "../db.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const rawReference = new URL(request.url).searchParams.get("reference");
  // Safepay may append its own return parameters using a second "?" rather
  // than "&". In that case URLSearchParams includes "?plan_id=..." in the
  // reference value. Keep only the original ProfitPilot reference.
  const reference = rawReference?.split("?")[0]?.trim();
  if (!reference || !/^pp_[0-9a-f-]{36}$/i.test(reference)) {
    return { status: "NOT_FOUND" as const };
  }

  const subscription = await prisma.billingSubscription.findUnique({
    where: { reference },
    select: { status: true },
  });

  if (!subscription) return { status: "NOT_FOUND" as const };

  // Never send a customer to Shopify setup until Safepay's signed webhook
  // has confirmed the subscription is active.
  if (subscription.status === "ACTIVE" || subscription.status === "TRIALING") {
    return redirect("/account/shopify");
  }

  return { status: subscription.status };
}

export default function BillingComplete() {
  const { status } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();

  useEffect(() => {
    if (status !== "PENDING") return;
    const timer = window.setInterval(() => {
      revalidator.revalidate();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [status, revalidator]);

  const pending = status === "PENDING";
  const failed = status === "PAYMENT_FAILED" || status === "CHECKOUT_ERROR";
  const stopped = status === "CANCELLED" || status === "ENDED" || status === "PAUSED";

  return (
    <main style={{ maxWidth: 680, margin: "80px auto", padding: 24, color: "#173354", fontFamily: "Inter,system-ui,sans-serif" }}>
      <h1>{pending ? "Confirming your payment…" : failed ? "Payment could not be confirmed" : stopped ? "Subscription is not active" : "We couldn't find this checkout"}</h1>
      {pending ? (
        <>
          <p>Your Safepay checkout has returned successfully. ProfitPilot is waiting for Safepay's secure payment confirmation. This page checks automatically every few seconds.</p>
          <p>Please keep this page open. Once payment is verified, we will take you directly to Shopify store configuration.</p>
          <p role="status" aria-live="polite" style={{ color: "#536985" }}>Current status: {status}</p>
        </>
      ) : failed ? (
        <>
          <p>Safepay has not confirmed a successful payment. No ProfitPilot access has been enabled.</p>
          <a href="/billing">Return to plans and try checkout again</a>
        </>
      ) : stopped ? (
        <>
          <p>This subscription is not active. Contact ProfitPilot support if you believe this is an error.</p>
          <a href="/billing">View plans</a>
        </>
      ) : (
        <>
          <p>This checkout reference is missing or could not be found. Please return to the plans page and start a new checkout.</p>
          <a href="/billing">Return to plans</a>
        </>
      )}
    </main>
  );
}
