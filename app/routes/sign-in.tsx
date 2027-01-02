import { redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

export function loader(_args: LoaderFunctionArgs) {
  return redirect("/account/login");
}

export default function SignInAlias() {
  return null;
}
