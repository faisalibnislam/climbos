import { Suspense } from "react";
import { SocialPage } from "@/screens/partners/social";

export const metadata = { title: "Social" };
export default function Page() { return <Suspense><SocialPage /></Suspense>; }
