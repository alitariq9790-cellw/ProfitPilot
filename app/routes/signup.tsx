import { Form, Link, useActionData } from "react-router";
import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { createAccountCookie, hashPassword } from "../lib/customer-auth.server";
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const password = String(form.get("password") || ""), plan = String(form.get("plan") || "");
  if (!/^\S+@\S+\.\S+$/.test(email)) return Response.json({error:"Enter a valid email address."},{status:400});
  if (password.length < 12) return Response.json({error:"Use a password with at least 12 characters."},{status:400});
  if (!["foundation","automate"].includes(plan)) return Response.json({error:"Choose one plan to continue."},{status:400});
  const existing = await prisma.customerAccount.findUnique({where:{email},select:{id:true}});
  if (existing) return Response.json({error:"An account already exists for this email. Please sign in."},{status:409});
  const account = await prisma.customerAccount.create({data:{email,passwordHash:await hashPassword(password)},select:{id:true}});
  const headers = new Headers({"Set-Cookie":createAccountCookie(account.id)});
  headers.set("Location",`/billing?email=${encodeURIComponent(email)}&plan=${plan}`);
  return new Response(null,{status:302,headers});
}
export default function SignUp() {
  const result = useActionData<typeof action>() as {error?:string}|undefined;
  return <main className="account-shell"><section className="account-card">
    <a className="account-brand" href="/"><img src="/vexomera-logo.svg" alt="Vexomera"/></a>
    <p className="account-eyebrow">GET STARTED WITH VEXOMERA</p><h1>Create your account</h1>
    <p className="account-subtitle">Create your login and choose your plan once. Your selection carries through to checkout.</p>
    {result?.error && <p className="account-error" role="alert">{result.error}</p>}
    <Form method="post" className="account-form">
      <label>Email address<input name="email" type="email" autoComplete="email" required placeholder="you@company.com"/></label>
      <label>Password<input name="password" type="password" autoComplete="new-password" minLength={12} required placeholder="At least 12 characters"/></label>
      <fieldset><legend>Choose your plan</legend>
        <label className="plan-choice"><input type="radio" name="plan" value="foundation" required defaultChecked/><span><b>Foundation</b><small>$239 / month · Core Shopify analytics</small></span></label>
        <label className="plan-choice"><input type="radio" name="plan" value="automate" required/><span><b>Automate</b><small>$549 / month · AI Operator and automation</small></span></label>
      </fieldset>
      <button type="submit">Create account & continue →</button>
    </Form>
    <p className="account-switch">Already have an account? <Link to="/signin">Sign in</Link></p>
    <p className="account-footnote">AI features are exclusive to Automate. Foundation includes no AI features.</p>
  </section></main>;
}