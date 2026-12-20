import { Suspense } from "react";
import { Segments } from "@/screens/campaigns/segments";

export const metadata = { title: "Segments" };
export default function Page() { return <Suspense><Segments /></Suspense>; }
