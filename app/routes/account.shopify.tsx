import type { LoaderFunctionArgs } from "react-router";
import { Form } from "react-router";
import { redirect } from "react-router";
import { requireActiveCustomer } from "../lib/customer-auth.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { user, subscription } = await requireActiveCustomer(request);
  if (!user) return redirect("/account/login");
  if (!subscription) return redirect("/billing");
  return { user, subscription };
}

export default function ShopifySetup() {
  return (
    <main style={{ minHeight: "100vh", padding: "64px 20px", background: "#f5f8fc", color: "#173354", fontFamily: "Inter,system-ui,sans-serif" }}>
      <section style={{ maxWidth: 560, margin: "0 auto", padding: 32, border: "1px solid #d8e1ed", borderRadius: 18, background: "#fff", boxShadow: "0 18px 60px rgba(20,50,85,.08)" }}>
        <a href="/" style={{ color: "#244f83", textDecoration: "none" }}>← ProfitPilot</a>
        <p style={{ marginTop: 28, color: "#426b9c", fontSize: 11, fontWeight: 800, letterSpacing: 1.5 }}>SUBSCRIPTION ACTIVE</p>
        <h1 style={{ fontSize: 34, margin: "8px 0 12px" }}>Connect your Shopify store</h1>
        <p style={{ color: "#536985", lineHeight: 1.7 }}>Your ProfitPilot account is ready. Enter your permanent Shopify store domain to continue to Shopify's secure authorization screen.</p>
        <Form method="post" action="/auth/login" style={{ display: "grid", gap: 12, marginTop: 24 }}>
          <label htmlFor="shop" style={{ fontWeight: 700, fontSize: 13 }}>Shopify store domain</label>
          <input id="shop" name="shop" type="text" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false} placeholder="your-store.myshopify.com" required style={{ padding: 14, border: "1px solid #cbd7e6", borderRadius: 9, color: "#173354", font: "inherit" }} />
          <button type="submit" style={{ padding: 15, border: 0, borderRadius: 9, background: "#173e70", color: "#fff", fontWeight: 800, cursor: "pointer" }}>Continue to Shopify configuration →</button>
        </Form>
        <p style={{ color: "#7a8ba2", fontSize: 12, marginTop: 20 }}>Signed in as your ProfitPilot account. Your Shopify password is entered only on Shopify.</p>
        <Form method="post" action="/account/logout"><button type="submit" style={{ padding: 0, border: 0, background: "transparent", color: "#426b9c", cursor: "pointer" }}>Sign out</button></Form>
      </section>
    </main>
  );
}
