import { Settings } from "@/screens/settings";

export const metadata = { title: "Settings" };
export default async function Page({ params }: { params: Promise<{ section: string }> }) { return <Settings section={(await params).section} />; }
