import { ImportPage } from "@/screens/crm/import";

export const metadata = { title: "Import" };
export default async function Page({ searchParams }: { searchParams: Promise<{ earlier?: string }> }) { return <ImportPage earlier={Boolean((await searchParams).earlier)} />; }
