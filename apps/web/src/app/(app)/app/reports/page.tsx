import { Suspense } from "react";
import { ReportsPage } from "@/screens/reports/reports";

export const metadata = { title: "Reports" };
export default function Page() { return <Suspense><ReportsPage /></Suspense>; }
