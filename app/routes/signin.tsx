import { Form, Link, useActionData } from "react-router";
import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { createAccountCookie, verifyPassword } from "../lib/customer-auth.server";
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const email = String(form.get("email") || "").trim().toLowerCase();
  const password = String(form.get("password") || "");
  const account = await prisma.customerAccount.findUnique({where:{email}});
  if (!account || !(await verifyPassword(password, account.passwordHash))) {
    return Response.json({error:"Email or password is incorrect."},{status:401});
  }
  return new Response(null,{status:302,headers:{
    "Set-Cookie":createAccountCookie(account.id),"Location":"/account"
  }});
}
export default function SignIn() {
  const result = useActionData<typeof action>() as {error?:string}|undefined;
  return <main className="account-shell"><section className="account-card">
    <a className="account-brand" href="/"><img src="/vexomera-logo.svg" alt="Vexomera"/></a>
    <p className="account-eyebrow">WELCOME BACK</p><h1>Sign in to Vexomera</h1>
    <p className="account-subtitle">Access your account and continue to your Shopify workspace.</p>
    {result?.error && <p className="account-error" role="alert">{result.error}</p>}
    <Form method="post" className="account-form">
      <label>Email address<input name="email" type="email" autoComplete="email" required placeholder="you@company.com"/></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required/></label>
      <button type="submit">Sign in →</button>
    </Form>
    <p className="account-switch">New to Vexomera? <Link to="/signup">Create an account</Link></p>
  </section></main>;
}