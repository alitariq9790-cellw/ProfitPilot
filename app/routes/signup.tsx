import { redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

export function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const plan = url.searchParams.get("plan");
  return redirect(plan === "automate" ? "/account/signup?plan=automate" : "/account/signup");
}

export default function SignUpAlias() {
  return null;
}
