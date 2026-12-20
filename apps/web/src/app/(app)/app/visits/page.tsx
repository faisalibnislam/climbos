import { Suspense } from "react";
import { VisitsPage } from "@/screens/reports/visits";

export const metadata = { title: "Visits" };
export default function Page() { return <Suspense><VisitsPage /></Suspense>; }
