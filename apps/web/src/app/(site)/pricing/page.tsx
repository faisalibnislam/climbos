import { permanentRedirect } from "next/navigation";

// climbOS is an invite-only beta with no public prices: old pricing links go to Request a demo.
export default function Pricing() {
  permanentRedirect("/demo");
}
