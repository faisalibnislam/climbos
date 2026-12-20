import { RecordPage } from "@/screens/crm/record-view";

export const metadata = { title: "Deal" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <RecordPage kind="deal" id={id} />; }
