import { redirect } from "react-router";
import type { LoaderFunctionArgs } from "react-router";

export function loader(_args: LoaderFunctionArgs) {
  return redirect("/account/signup");
}

export default function SignUpAlias() {
  return null;
}
