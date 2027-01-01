import { Link, redirect, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import { clearAccountCookie, readAccountCookie } from "../lib/customer-auth.server";
export async function loader({request}:LoaderFunctionArgs) {
  const id = readAccountCookie(request);
  if (!id) throw redirect("/signin");
  const account = await prisma.customerAccount.findUnique({where:{id},select:{email:true}});
  if (!account) throw redirect("/signin",{headers:{"Set-Cookie":clearAccountCookie()}});
  const subscription = await prisma.billingSubscription.findFirst({where:{customerEmail:account.email},orderBy:{createdAt:"desc"},select:{status:true,planCode:true}});
  return {account,subscription};
}
export async function action() { return redirect("/",{headers:{"Set-Cookie":clearAccountCookie()}}); }
export default function AccountHome() {
  const {account,subscription} = useLoaderData<typeof loader>();
  return <main className="account-shell"><section className="account-card">
    <a className="account-brand" href="/"><img src="/vexomera-logo.svg" alt="Vexomera"/></a>
    <p className="account-eyebrow">YOUR VEXOMERA ACCOUNT</p><h1>Account overview</h1>
    <p className="account-subtitle">Signed in as <b>{account.email}</b>.</p>
    <div className="account-next"><b>Subscription status: {subscription?.status || "No plan selected"}</b><p>{subscription?.planCode ? `Selected plan: ${subscription.planCode === "automate" ? "Automate" : "Foundation"}.` : "Choose a plan to continue."} Store connection is available after Safepay confirms your subscription.</p>{subscription?.status === "ACTIVE" ? <Link to="/auth/login">Connect Shopify →</Link> : <Link to="/billing">Continue to plans and checkout →</Link>}</div>
    <form method="post"><button className="account-secondary" type="submit">Sign out</button></form>
  </section></main>;
}