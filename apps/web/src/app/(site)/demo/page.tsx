import { redirect } from "next/navigation";

// Demo requests are closed (2026-12-19). Old links go to the home page.
export default function Demo() {
  redirect("/");
}
