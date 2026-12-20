import { Suspense } from "react";
import { AutomationsPage } from "@/screens/automations/list";

export const metadata = { title: "Automation recipes" };
export default function Page() { return <Suspense><AutomationsPage tab="recipes" /></Suspense>; }
