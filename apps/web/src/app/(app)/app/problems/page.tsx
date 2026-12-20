import { Suspense } from "react";
import { Problems } from "@/screens/problems";

export const metadata = { title: "Problems" };
export default function Page() { return <Suspense><Problems /></Suspense>; }
