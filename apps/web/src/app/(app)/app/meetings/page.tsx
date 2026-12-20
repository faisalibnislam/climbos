import { Suspense } from "react";
import { MeetingsPage } from "@/screens/partners/meetings";

export const metadata = { title: "Meetings" };
export default function Page() { return <Suspense><MeetingsPage /></Suspense>; }
