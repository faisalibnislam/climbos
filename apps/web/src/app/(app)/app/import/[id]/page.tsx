import { ImportOne } from "@/screens/crm/import";

export const metadata = { title: "Import" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <ImportOne id={(await params).id} />; }
