import { Suspense } from "react";
import { AutomationPage } from "@/screens/automations/builder";

export const metadata = { title: "Automation" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <Suspense><AutomationPage id={decodeURIComponent(id)} /></Suspense>; }
