import { RecordPage } from "@/screens/crm/record-view";

export const metadata = { title: "Person" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <RecordPage kind="person" id={id} />; }
