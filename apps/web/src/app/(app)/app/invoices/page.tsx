import { Suspense } from "react";
import { InvoicesPage } from "@/screens/partners/invoices";

export const metadata = { title: "Invoices" };
export default function Page() { return <Suspense><InvoicesPage /></Suspense>; }
