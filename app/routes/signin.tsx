import { redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

export function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  const returnTo = url.searchParams.get("returnTo");
  return redirect(returnTo ? `/account/login?returnTo=${encodeURIComponent(returnTo)}` : "/account/login");
}

export default function SignInAlias() {
  return null;
}
