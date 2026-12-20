import { Suspense } from "react";
import { DuplicatesPage } from "@/screens/crm/duplicates";

export const metadata = { title: "Merge duplicates" };
export default function Page() { return <Suspense><DuplicatesPage /></Suspense>; }
