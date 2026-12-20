import { Suspense } from "react";
import { AutomationsPage } from "@/screens/automations/list";

export const metadata = { title: "Automations" };
export default function Page() { return <Suspense><AutomationsPage tab="list" /></Suspense>; }
