import { redirect } from "next/navigation";

// climbOS is an invite-only beta with no public prices: old pricing links go to the home page.
export default function Pricing() {
  redirect("/");
}
