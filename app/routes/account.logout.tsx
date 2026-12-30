import type { ActionFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { clearCustomerSessionCookie } from "../lib/customer-auth.server";

export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  return redirect("/account/login", { headers: { "Set-Cookie": clearCustomerSessionCookie() } });
}
