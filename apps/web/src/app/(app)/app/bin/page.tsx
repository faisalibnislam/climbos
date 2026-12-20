import { Suspense } from "react";
import { BinPage } from "@/screens/crm/bin";

export const metadata = { title: "Bin" };
export default function Page() { return <Suspense><BinPage /></Suspense>; }
